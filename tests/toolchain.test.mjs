import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
    accessSync, closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { getShellSpawnArgs } from '/usr/src/app/dist/utils/shell.js';

const requireFromApp = createRequire('/usr/src/app/package.json');
const { getDefaultEnvironment } = await import(requireFromApp.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
const aquaHomeRoot = '/root/.local/share/aquaproj-aqua';
const aquaHomeBin = `${aquaHomeRoot}/bin`;
const aquaImageRoot = '/opt/aquaproj-aqua';
const aquaImageBin = `${aquaImageRoot}/bin`;
const aquaExecutable = `${aquaImageBin}/aqua`;
const aquaProfile = '/etc/profile.d/aquaproj-aqua.sh';
const systemDirectories = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'];

/** Run a command with Desktop Commander's shell arguments and the MCP SDK's default environment. */
function runShell(shell, command, env = getDefaultEnvironment(), timeout = shell === 'pwsh' ? 30000 : 10000) {
    const { executable, args, useShellOption } = getShellSpawnArgs(shell, command);
    const result = spawnSync(executable, args, {
        shell: useShellOption,
        env,
        encoding: 'utf8',
        timeout,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trimEnd().split('\n');
}

/** Check that PATH prioritizes image commands and includes one proxy directory after system directories. */
function assertAquaPath(shellPath, proxyDirectory, shell) {
    const pathEntries = shellPath.split(':');
    const firstImageIndex = shell === 'pwsh' && pathEntries[0] === '/usr/lib/powershell' ? 1 : 0;
    const proxyIndex = pathEntries.indexOf(proxyDirectory);
    assert.equal(pathEntries.indexOf(aquaImageBin), firstImageIndex, shellPath);
    assert.equal(pathEntries.lastIndexOf(aquaImageBin), firstImageIndex, shellPath);
    assert.ok(proxyIndex >= 0, shellPath);
    assert.equal(pathEntries.lastIndexOf(proxyDirectory), proxyIndex, shellPath);
    for (const directory of systemDirectories) {
        const systemIndex = pathEntries.lastIndexOf(directory);
        assert.ok(systemIndex < 0 || (systemIndex > firstImageIndex && systemIndex < proxyIndex), shellPath);
    }
}

const posixCommand = String.raw`
    set -e
    command -v aqua
    aqua --version
    printf '%s\n' "$PATH"
`;
const powerShellCommand = `
    $ErrorActionPreference = 'Stop'
    (Get-Command aqua -CommandType Application).Path
    aqua --version
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $env:PATH
    $PSVersionTable.PSVersion.Major
`;

for (const shell of ['/bin/sh', 'bash', 'pwsh']) {
    test(`aqua is available through Desktop Commander's ${shell} spawn configuration`,
        /** Verify aqua lookup, version, and PATH order in the selected shell. */
        () => {
            const isPowerShell = shell === 'pwsh';
            const [resolvedAqua, aquaVersion, shellPath, powerShellMajor] =
                runShell(shell, isPowerShell ? powerShellCommand : posixCommand);

            assert.equal(resolvedAqua, aquaExecutable);
            assert.match(aquaVersion, /^(?:aqua version )?v?2\.65\.2(?:\s|$)/);
            assertAquaPath(shellPath, aquaHomeBin, shell);
            if (isPowerShell) {
                assert.match(powerShellMajor, /^\d+$/);
                assert.ok(Number(powerShellMajor) >= 7);
            }
        });
}

test('bash uses the aqua root from AQUA_ROOT_DIR when supplied',
    /** Verify that a login shell puts a custom proxy directory after image commands. */
    () => {
        const aquaRoot = '/tmp/custom-aqua-root';
        const [shellPath] = runShell('bash', 'printf "%s\\n" "$PATH"', {
            ...getDefaultEnvironment(),
            AQUA_ROOT_DIR: aquaRoot,
        });
        assertAquaPath(shellPath, `${aquaRoot}/bin`, 'bash');
    });

test('aqua login profile is idempotent in the default MCP environment',
    /** Compare PATH after the first and second sourcing of the login profile. */
    () => {
        const [firstPath, secondPath] = runShell('/bin/sh', String.raw`
            set -e
            . /etc/profile.d/aquaproj-aqua.sh
            printf '%s\n' "$PATH"
            . /etc/profile.d/aquaproj-aqua.sh
            printf '%s\n' "$PATH"
        `);
        assertAquaPath(firstPath, aquaHomeBin, '/bin/sh');
        assert.equal(secondPath, firstPath);
    });

test('aqua proxies cannot shadow image executables',
    /** Populate the proxy directory temporarily and compare command resolution across launch paths. */
    (t) => {
        const expectedExecutables = ['/usr/local/bin/node', '/usr/bin/gh', '/usr/bin/git', '/usr/bin/jq'];
        const marker = 'unexpected-aqua-proxy';
        const createdDirectories = [];
        const createdFiles = [];
        t.after(
            /** Restore the original layout, including any previously absent parent directories. */
            () => {
                for (const file of createdFiles) {
                    unlinkSync(file);
                }
                for (const directory of createdDirectories.reverse()) {
                    rmdirSync(directory);
                }
            });

        for (const directory of ['/root/.local', '/root/.local/share', aquaHomeRoot, aquaHomeBin]) {
            const entry = lstatSync(directory, { throwIfNoEntry: false });
            if (entry) {
                assert.ok(entry.isDirectory(), directory);
            } else {
                mkdirSync(directory);
                createdDirectories.push(directory);
            }
        }
        for (const command of ['node', 'gh', 'git', 'jq']) {
            const proxy = `${aquaHomeBin}/${command}`;
            const descriptor = openSync(proxy, 'wx', 0o755);
            createdFiles.push(proxy);
            try {
                writeFileSync(descriptor, `#!/bin/sh\nprintf '%s\\n' '${marker}'\nexit 97\n`);
            } finally {
                closeSync(descriptor);
            }
            accessSync(proxy, constants.X_OK);
        }

        const lookup = 'command -v node && command -v gh && command -v git && command -v jq';
        assert.deepEqual(runShell('/bin/sh', lookup, process.env), expectedExecutables);
        assert.deepEqual(runShell('/bin/sh', lookup), expectedExecutables);
        assert.deepEqual(runShell('bash', lookup), expectedExecutables);
        assert.deepEqual(runShell('pwsh', `
            $ErrorActionPreference = 'Stop'
            foreach ($tool in 'node', 'gh', 'git', 'jq') {
                (Get-Command $tool -CommandType Application | Select-Object -First 1).Path
            }
        `), expectedExecutables);

        const versions = runShell('/bin/sh', 'node --version && jq --version');
        assert.doesNotMatch(versions.join('\n'), new RegExp(marker));
    });

test('PowerShell telemetry is disabled in the image and in Desktop Commander login and non-login shells',
    /** Check that PowerShell launches restore the opt-out after the SDK filters the environment. */
    () => {
        assert.equal(process.env.POWERSHELL_TELEMETRY_OPTOUT, '1');
        const env = getDefaultEnvironment();
        assert.equal(env.POWERSHELL_TELEMETRY_OPTOUT, undefined);
        assert.deepEqual(runShell('pwsh', '$env:POWERSHELL_TELEMETRY_OPTOUT', env), ['1']);
        assert.deepEqual(runShell('/bin/sh', String.raw`
            set -e
            command -v pwsh
            pwsh -NoProfile -NonInteractive -Command '$env:POWERSHELL_TELEMETRY_OPTOUT'
        `, env, 30000), ['/usr/local/bin/pwsh', '1']);
    });

/** Verify that the image keeps the executable outside the persistent home volume. */
test('aqua uses an image binary outside the volume and leaves its home root empty', () => {
    assert.ok(lstatSync(aquaExecutable).isFile());
    accessSync(aquaExecutable, constants.X_OK);
    assert.deepEqual(readdirSync(aquaImageRoot), ['bin']);
    assert.deepEqual(readdirSync(`${aquaImageRoot}/bin`), ['aqua']);
    assert.ok(lstatSync(aquaProfile).isFile());
    assert.equal(lstatSync('/root/.sigstore', { throwIfNoEntry: false }), undefined);
    assert.equal(process.env.AQUA_ROOT_DIR, undefined);
    const homeRoot = lstatSync(aquaHomeRoot, { throwIfNoEntry: false });
    if (homeRoot) {
        assert.ok(homeRoot.isDirectory());
        assert.deepEqual(readdirSync(aquaHomeRoot), []);
    }
});
