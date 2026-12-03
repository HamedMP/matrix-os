# Central Onboarding Guardian (ENG-700). Build from the monorepo root:
#   docker build -f packages/guardian/Dockerfile .
# The ops compose overlay (distro/observability/docker-compose.observability.yml)
# builds it this way. Runtime is TypeScript through tsx, like `pnpm start`:
# @matrix-os/contracts ships .ts sources only.
#
# Debian slim rather than Alpine: the Agent SDK spawns its bundled Claude
# runtime, which is built and tested against glibc first.

FROM node:24-bookworm-slim AS base

RUN corepack enable && corepack prepare pnpm@10.33.4 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY patches patches
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/guardian/package.json packages/guardian/package.json

FROM base AS deps

# Dev dependencies stay: tsx runs the service. The global virtual store is
# off so node_modules is self-contained inside the image.
RUN pnpm install --frozen-lockfile --ignore-scripts \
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

COPY --from=deps --chown=guardian:guardian /app/package.json /app/tsconfig.json ./
COPY --from=deps --chown=guardian:guardian /app/node_modules ./node_modules
COPY --from=deps --chown=guardian:guardian /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=deps --chown=guardian:guardian /app/packages/guardian/node_modules ./packages/guardian/node_modules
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
