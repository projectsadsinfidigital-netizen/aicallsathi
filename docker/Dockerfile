# Generic multi-stage image for VoxLead Node services (api | worker | voice-service).
#   docker build -f docker/Dockerfile --build-arg APP=api -t voxlead-api .
ARG NODE_VERSION=22-alpine

FROM node:${NODE_VERSION} AS base
RUN corepack enable
WORKDIR /repo

FROM base AS build
ARG APP
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @voxlead/${APP} build
# Production node_modules for just this app (workspace packages are bundled by tsup).
RUN pnpm --filter @voxlead/${APP} deploy --legacy --prod /out \
 && cp -r apps/${APP}/dist /out/dist

FROM node:${NODE_VERSION} AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S voxlead && adduser -S voxlead -G voxlead
COPY --from=build --chown=voxlead:voxlead /out /app
USER voxlead
CMD ["sh", "-c", "node dist/$( [ -f dist/server.js ] && echo server.js || echo index.js )"]
