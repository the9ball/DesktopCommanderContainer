import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';

/** Create a scratch directory and register its cleanup even if the test fails. */
function createScratchDirectory(context) {
    const directory = mkdtempSync('/tmp/media-tools-');
    context.after(() => rmSync(directory, { recursive: true, force: true }));
    return directory;
}

/** Run a tool in the scratch directory and return its combined output after checking its exit status. */
function runTool(command, argumentsList, directory, expectFailure = false) {
    const result = spawnSync(command, argumentsList, {
        cwd: directory,
        env: {
            ...process.env,
            HOME: directory,
            XDG_CONFIG_HOME: directory,
            XDG_CACHE_HOME: directory,
            TMPDIR: directory,
            LC_ALL: 'C.UTF-8',
        },
        encoding: 'utf8',
        timeout: 7000,
        killSignal: 'SIGKILL',
    });
    assert.ifError(result.error);
    const output = `${result.stdout}\n${result.stderr}`;
    assert.ok(expectFailure ? result.status > 0 : result.status === 0,
        `${command} ${argumentsList[0]} exited with status ${result.status}: ${output}`);
    return output;
}

/** Encode a short synthetic tone as an MP3 in the supplied directory. */
function createMp3(directory, filename) {
    runTool('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.1',
        '-c:a', 'libmp3lame', filename], directory);
}

for (const [command, argumentsList] of [
    ['yt-dlp', ['--version']],
    ['ffmpeg', ['-version']],
    ['ffprobe', ['-version']],
    ['python3', ['-c', 'import mutagen']],
    ['rclone', ['version']],
    ['zip', ['-v']],
]) {
    /** Verify that the selected tool can run or that Python can import mutagen. */
    test(`${command} ${argumentsList.join(' ')} succeeds`, (context) => {
        runTool(command, argumentsList, createScratchDirectory(context));
    });
}

/** Verify that the installed unzip is the Info-ZIP executable. */
test('unzip reports Info-ZIP', (context) => {
    assert.match(runTool('unzip', ['-v'], createScratchDirectory(context)), /Info-ZIP/);
});

/** Verify that ffmpeg encodes an MP3 with a Japanese filename and ffprobe recognizes it. */
test('ffmpeg converts a tone to MP3', (context) => {
    const directory = createScratchDirectory(context);
    const filename = '試験音.mp3';
    createMp3(directory, filename);
    const output = runTool('ffprobe', ['-v', 'error', '-select_streams', 'a:0',
        '-show_entries', 'stream=codec_name', '-of', 'default=nw=1:nk=1', filename], directory);
    assert.equal(output.trim(), 'mp3');
});

/**
 * Verify that mutagen round-trips Japanese text and PNG cover art as ID3v2.3.
 * Generate separate fixtures so the tag check can run independently of the conversion check.
 */
test('mutagen writes and reads ID3v2.3 tags', (context) => {
    const directory = createScratchDirectory(context);
    const filename = '楽曲.mp3';
    const coverFilename = '表紙.png';
    createMp3(directory, filename);
    runTool('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=16x16',
        '-frames:v', '1', '-threads:v', '1', coverFilename], directory);

    const values = ['夕焼け', '演奏者', '音楽隊', '作品集', '録音メモ'];
    const script = `
import base64
import json
import sys
from pathlib import Path
from mutagen.id3 import APIC, COMM, ID3, TALB, TIT2, TPE1, TPE2

filename, cover_filename, title, artist, album_artist, album, comment = sys.argv[1:]
tags = ID3()
for frame, value in zip((TIT2, TPE1, TPE2, TALB), (title, artist, album_artist, album)):
    tags.add(frame(encoding=1, text=[value]))
tags.add(COMM(encoding=1, lang='jpn', desc='', text=[comment]))
tags.add(APIC(mime='image/png', type=3, data=Path(cover_filename).read_bytes()))
tags.save(filename, v2_version=3)

reopened = ID3(filename)
print(json.dumps({
    'text': [reopened[key].text[0] for key in ('TIT2', 'TPE1', 'TPE2', 'TALB', 'COMM::jpn')],
    'covers': [{'mime': cover.mime, 'type': cover.type, 'data': base64.b64encode(cover.data).decode('ascii')}
               for cover in reopened.getall('APIC')],
    'version': reopened.version[:2],
}))`;
    assert.deepEqual(JSON.parse(runTool('python3', ['-c', script, filename, coverFilename, ...values], directory)), {
        text: values,
        covers: [{ mime: 'image/png', type: 3, data: readFileSync(`${directory}/${coverFilename}`).toString('base64') }],
        version: [2, 3],
    });
});

/**
 * Verify that zip and unzip preserve a Japanese MP3 entry and pass the archive integrity check.
 * Generate a local fixture so the archive check does not depend on another test's output.
 */
test('zip archives an MP3 with a Japanese filename', (context) => {
    const directory = createScratchDirectory(context);
    const filename = '試験音.mp3';
    const archive = 'media.zip';
    createMp3(directory, filename);
    runTool('zip', [archive, filename], directory);
    runTool('unzip', ['-t', archive], directory);
    assert.ok(runTool('unzip', ['-l', archive], directory).includes(filename));
});

/** Verify that rclone copies file contents between local directories using an empty config. */
test('rclone copies a local file offline', (context) => {
    const directory = createScratchDirectory(context);
    const config = `${directory}/rclone.conf`;
    const content = 'offline copy';
    mkdirSync(`${directory}/source`);
    mkdirSync(`${directory}/destination`);
    writeFileSync(config, '');
    writeFileSync(`${directory}/source/input.txt`, content);
    runTool('rclone', ['copy', 'source', 'destination', '--config', config], directory);
    assert.equal(readFileSync(`${directory}/destination/input.txt`, 'utf8'), content);
});

/** Verify that yt-dlp detects deno before rejecting an invocation without a URL. */
test('yt-dlp detects deno for JavaScript challenges', (context) => {
    const output = runTool('yt-dlp', ['-v'], createScratchDirectory(context), true);
    assert.match(output, /^\[debug\] JS runtimes:[^\r\n]*\bdeno\b/m);
});

/** Verify that the image does not contain an rclone configuration directory or symlink. */
test('the image has no baked rclone configuration', () => {
    assert.equal(lstatSync('/root/.config/rclone', { throwIfNoEntry: false }), undefined);
});
