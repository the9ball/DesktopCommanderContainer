FROM node:lts-alpine AS base

ENV MCP_CLIENT_DOCKER=true

RUN apk upgrade --no-cache \
    && apk add --no-cache \
    bash \
    curl \
    git \
    github-cli \
    jq \
    patch \
    powershell \
    py3-beautifulsoup4 \
    py3-lxml \
    py3-pip \
    python3 \
    ripgrep

RUN npm install --global --ignore-scripts --no-audit --no-fund npm@11.21.2 \
    && npm cache clean --force

FROM base AS build
WORKDIR /usr/src/app

COPY DesktopCommanderMCP/ .
COPY patches/runtime-dependencies.patch /tmp/
RUN patch -p1 < /tmp/runtime-dependencies.patch \
    && npm ci --ignore-scripts \
    && npm rebuild @vscode/ripgrep

COPY patches/pass-gh-token-to-mcp.patch /tmp/
COPY patches/inherit-working-directory.patch /tmp/
RUN patch -p1 < /tmp/pass-gh-token-to-mcp.patch \
    && patch -p1 < /tmp/inherit-working-directory.patch \
    && npm run build \
    && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# Keep development-dependency layers out of the delivered image's ancestry.
FROM base AS runtime

ARG AQUA_VERSION=v2.65.2
ARG AQUA_INSTALLER_VERSION=v4.1.1
ARG AQUA_INSTALLER_SHA256=c0acde4802a1edd8b8201fd4cc1f0e52700cd4feb875f9c9793381b5b0ca2065

# The home volume can hide image files under /root.
RUN curl --fail --silent --show-error --location \
    --output /tmp/aqua-installer \
    "https://raw.githubusercontent.com/aquaproj/aqua-installer/${AQUA_INSTALLER_VERSION}/aqua-installer" \
    && printf '%s  %s\n' "${AQUA_INSTALLER_SHA256}" /tmp/aqua-installer | sha256sum -c - \
    && AQUA_ROOT_DIR=/tmp/aqua-bootstrap sh /tmp/aqua-installer -v "${AQUA_VERSION}" \
    && install -D -m 0755 "$(readlink -f /tmp/aqua-bootstrap/bin/aqua)" /opt/aquaproj-aqua/bin/aqua \
    && rm -rf /tmp/aqua-bootstrap /tmp/aqua-installer /root/.sigstore

# Prefer the pinned aqua and image tools before proxies in the persistent home volume.
# Desktop Commander's default environment uses /root as HOME and the default aqua root.
ENV PATH=/opt/aquaproj-aqua/bin:${PATH}:/root/.local/share/aquaproj-aqua/bin
ENV POWERSHELL_TELEMETRY_OPTOUT=1

RUN printf '%s\n' \
    '# Alpine resets PATH for login shells. Put image aqua first and tool proxies last.' \
    'PATH=$(' \
    '    aqua_image_bin=/opt/aquaproj-aqua/bin' \
    '    aqua_root_bin=${AQUA_ROOT_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/aquaproj-aqua}/bin' \
    '    aqua_path=$aqua_image_bin' \
    '    remaining_path=${PATH+"$PATH:"}' \
    '    while [ -n "$remaining_path" ]; do' \
    '        directory=${remaining_path%%:*}' \
    '        remaining_path=${remaining_path#*:}' \
    '        case "$directory" in' \
    '            "$aqua_image_bin"|"$aqua_root_bin") ;;' \
    '            *) aqua_path=$aqua_path:$directory ;;' \
    '        esac' \
    '    done' \
    '    if [ "$aqua_root_bin" != "$aqua_image_bin" ]; then' \
    '        aqua_path=$aqua_path:$aqua_root_bin' \
    '    fi' \
    '    printf "%s" "$aqua_path"' \
    ')' \
    'export PATH' \
    > /etc/profile.d/aquaproj-aqua.sh

# The MCP SDK omits this variable from the environment passed to Desktop Commander.
RUN printf '%s\n' 'export POWERSHELL_TELEMETRY_OPTOUT=1' > /etc/profile.d/powershell-telemetry.sh

# Non-login MCP shells receive the filtered environment, so every pwsh launch needs the opt-out.
RUN powershell_executable=$(readlink -f "$(command -v pwsh)") \
    && test -x "$powershell_executable" \
    && test "$powershell_executable" != /usr/local/bin/pwsh \
    && { printf '%s\n' '#!/bin/sh' 'export POWERSHELL_TELEMETRY_OPTOUT=1'; \
        printf 'exec "%s" "$@"\n' "$powershell_executable"; } > /usr/local/bin/pwsh \
    && chmod 0755 /usr/local/bin/pwsh

RUN command -v aqua \
    && aqua --version \
    && bash -l -c 'aqua_path=$(command -v aqua) && printf "%s\n" "$aqua_path" && test "$aqua_path" = /opt/aquaproj-aqua/bin/aqua' \
    && test "$(command -v pwsh)" = /usr/local/bin/pwsh \
    && pwsh --version \
    && rm -rf /root/.cache/powershell

WORKDIR /usr/src/app
COPY --from=build /usr/src/app/ ./

COPY bootstrap.sh /usr/local/bin/bootstrap
COPY container-logging.mjs /usr/local/lib/container-logging.mjs
RUN chmod +x /usr/local/bin/bootstrap

WORKDIR /workspace
