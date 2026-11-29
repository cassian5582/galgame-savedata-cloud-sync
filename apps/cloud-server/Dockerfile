FROM node:22-alpine AS builder

WORKDIR /workspace

RUN corepack enable && corepack prepare pnpm@10.34.8 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/shared/package.json apps/shared/
COPY apps/cloud-server/package.json apps/cloud-server/

RUN pnpm install --filter @savedata-sync/cloud-server... --frozen-lockfile --ignore-scripts

COPY apps/shared apps/shared
COPY apps/cloud-server apps/cloud-server

RUN pnpm --filter @savedata-sync/cloud-server build

FROM node:22-alpine AS runner

WORKDIR /app

RUN apk add --no-cache python3 git

ENV NODE_ENV=production
ENV CLOUD_HOST=0.0.0.0
ENV CLOUD_PORT=8787
ENV CLOUD_DATA_DIR=/data
ENV CLOUD_CONVERTERS_DIR=/savebridge
ENV CLOUD_CONVERTERS_REPO_URL=https://github.com/cassian5582/SaveBridge.git

RUN mkdir -p /data /savebridge && chown -R node:node /app /data /savebridge

COPY --from=builder --chown=node:node /workspace/apps/cloud-server/dist/index.mjs /app/index.mjs

USER node

VOLUME ["/data", "/savebridge"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.CLOUD_PORT || '8787') + '/api/v1/health').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/index.mjs"]
