# Image for sandboxed sessions: Claude Code and the Codex CLI, plus the basics they reach for.
# The broker rebuilds it automatically whenever anything in this directory changes.
FROM node:24-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl git less procps ripgrep jq python3 openssh-client \
        fonts-dejavu-core fonts-liberation \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
        -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g @anthropic-ai/claude-code @openai/codex && npm cache clean --force

# AWS CLI v2. Sessions started with an AWS profile get credentials from the broker through
# the credential_process in aws-config; AWS_CONFIG_FILE points there only for those.
RUN apt-get update && apt-get install -y --no-install-recommends unzip \
    && curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip" -o /tmp/awscli.zip \
    && unzip -q /tmp/awscli.zip -d /tmp && /tmp/aws/install \
    && rm -rf /tmp/aws /tmp/awscli.zip /var/lib/apt/lists/*
COPY aws-config /usr/local/share/kanbarn/aws-config

# Chromium's runtime libraries, so sessions (which have no root) can run headless browser
# tests with a browser they download themselves (e.g. `npx playwright install chromium`).
RUN npx --yes playwright@1.65.2 install-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm

COPY kanbarn-env.sh /etc/profile.d/kanbarn-env.sh
COPY kanbarn-entry kanbarn-run kanbarn-sync kanbarn-sync-github kanbarn-cred kanbarn-sync-claude kanbarn-sync-codex /usr/local/bin/

# GitHub auth comes from the broker over HTTPS; there are no SSH keys in here, so SSH
# remotes cloned on the host are rewritten. The mounted checkout is owned by the host
# user, which git would otherwise refuse as "dubious ownership".
RUN git config --system url.https://github.com/.insteadOf git@github.com: \
    && git config --system --add url.https://github.com/.insteadOf ssh://git@github.com/ \
    && git config --system safe.directory '*'

# The CLIs live in a root-owned global prefix, so they can't update themselves in here.
ENV DISABLE_AUTOUPDATER=1
USER node
# Each sandbox mounts its own volume here; made now so that volume is owned by node, not root.
RUN mkdir -p /home/node/.local/state/herdr-core
WORKDIR /home/node
ENTRYPOINT ["kanbarn-entry"]
