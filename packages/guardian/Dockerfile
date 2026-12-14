# Central Onboarding Guardian (ENG-700). Build from the monorepo root:
#   docker build -f packages/guardian/Dockerfile .
# The ops compose overlay (distro/observability/docker-compose.observability.yml)
# builds it this way. Runtime is TypeScript through tsx, like `pnpm start`:
# @matrix-os/contracts ships .ts sources only.
#
# NOT YET VERIFIED by a real build: run the build and a container smoke
# (GET /healthz) before the first deploy (docs/dev/onboarding-guardian.md).
#
# Debian slim rather than Alpine: the Agent SDK spawns its bundled Claude
# binary (@anthropic-ai/claude-agent-sdk-linux-x64, libc glibc).
#
# --ignore-scripts is deliberate: no package in the guardian's closure needs
# an install script. The Agent SDK and its per-platform binary packages
# declare no scripts (the binary ships in the optional dependency), and
# esbuild (via tsx) finds its binary through its optional platform package.

FROM node:24-bookworm-slim AS base

RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
WORKDIR /app

# Collect every workspace manifest so the frozen lockfile's importers all
# resolve. Only this stage sees the whole context; later stages copy just
# /manifests, so unrelated source edits do not bust the install cache.
FROM base AS manifests

COPY . /src
RUN mkdir -p /manifests \
    && cd /src \
    && for f in package.json packages/*/package.json apps/*/package.json \
         shell/package.json desktop/package.json marketing/package.json \
         marketing/web/package.json; do \
         if [ -f "$f" ]; then install -D -m 0644 "$f" "/manifests/$f"; fi; \
       done

FROM base AS deps

# 1. Download every locked package from the lockfile (cacheable). The root
#    manifest declares pnpm.patchedDependencies and the lockfile pins the
#    patched versions, so pnpm needs both it and the patch files from here on.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches patches
RUN pnpm fetch --config.enableGlobalVirtualStore=false

# 2. Link only the guardian's closure, offline, against all manifests.
#    The global virtual store is off so node_modules is self-contained.
COPY --from=manifests /manifests/ ./
RUN pnpm install --offline --frozen-lockfile --ignore-scripts \
    --config.enableGlobalVirtualStore=false \
    --filter '@matrix-os/guardian...'

FROM node:24-bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 1001 guardian \
    && useradd --system --uid 1001 --gid guardian --home-dir /home/guardian \
       --create-home --shell /usr/sbin/nologin guardian

WORKDIR /app

# Dev dependencies stay: tsx runs the service.
COPY --from=deps --chown=guardian:guardian /app/package.json ./
COPY --from=deps --chown=guardian:guardian /app/node_modules ./node_modules
COPY --from=deps --chown=guardian:guardian /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=deps --chown=guardian:guardian /app/packages/guardian/node_modules ./packages/guardian/node_modules
COPY --chown=guardian:guardian tsconfig.json ./
COPY --chown=guardian:guardian packages/contracts/package.json packages/contracts/package.json
COPY --chown=guardian:guardian packages/contracts/src packages/contracts/src
COPY --chown=guardian:guardian packages/guardian/package.json packages/guardian/tsconfig.json packages/guardian/
COPY --chown=guardian:guardian packages/guardian/src packages/guardian/src

ENV NODE_ENV=production
ENV HOME=/home/guardian
ENV PORT=8790

EXPOSE 8790

USER guardian

WORKDIR /app/packages/guardian

# Agent SDK session transcripts live under $HOME/.claude; compose mounts a
# named volume at /home/guardian so they survive restarts.
CMD ["node", "--import=tsx", "src/main.ts"]
