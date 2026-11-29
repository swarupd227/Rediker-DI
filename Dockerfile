# Rediker DI image: the server, which also serves the built shell from the same origin.
#   App image:   az acr build --registry <acr> --image rediker-di:<tag> .
#   Seed image:  az acr build --registry <acr> --image rediker-di-seed:<tag> --build-arg INCLUDE_SNAPSHOT=1 .
# The seed image also carries .snapshot/ (the Rediker extract, which holds student names) and runs the
# loader once; the app image never contains it.
FROM node:22-bookworm-slim AS build
ARG INCLUDE_SNAPSHOT=0
WORKDIR /app
# Dependencies first, so code changes reuse the cached install layer.
COPY package.json package-lock.json ./
COPY apps/shell/package.json apps/shell/
COPY packages/agents/package.json packages/agents/
COPY packages/block-schemas/package.json packages/block-schemas/
COPY packages/blocks/package.json packages/blocks/
COPY packages/semantic/package.json packages/semantic/
COPY packages/server/package.json packages/server/
COPY packages/stream-client/package.json packages/stream-client/
COPY packages/tokens/package.json packages/tokens/
COPY packages/ui/package.json packages/ui/
COPY packages/voice/package.json packages/voice/
COPY packages/warehouse/package.json packages/warehouse/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run tokens && npm -w @rdi/shell run build && npm run build:server \
 && if [ "$INCLUDE_SNAPSHOT" != "1" ]; then rm -rf .snapshot; fi

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8788 \
    DI_STATIC_DIR=/app/apps/shell/dist \
    DI_DATA_DIR=/tmp/rdi-data \
    RDI_MODELS_DIR=/app/packages/semantic/models
COPY --from=build /app /app
RUN chown -R node:node /app
USER node
EXPOSE 8788
# The server runs as one pre-built bundle (npm run build:server), so a cold start loads a single file
# instead of compiling TypeScript. The one-off seed job runs the loader from source:
#   npx tsx packages/warehouse/src/load.ts
CMD ["node", "--enable-source-maps", "dist-server/main.mjs"]
