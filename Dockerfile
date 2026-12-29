# Production image. CI builds it for linux/amd64 and linux/arm64 and publishes it with each release.
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS client-builder

WORKDIR /app
COPY package.json package-lock.json ./
# The client uses platform packages from the lockfile. SQLite's install hook is unnecessary here.
RUN npm ci --ignore-scripts
COPY tsconfig*.json vite.config.ts ./
COPY client/ ./client/
COPY src/shared/ ./src/shared/
RUN npm run build:client && chmod -R u=rwX,go=rX /app/dist

FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS server-deps

WORKDIR /app

# No install scripts and no compiler: better-sqlite3 brings its binaries for both platforms.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && chmod -R u=rwX,go=rX node_modules

# Set the modes here, so they don't depend on the checkout's umask.
COPY package.json package-lock.json /runtime/
COPY src/ /runtime/src/
COPY views/ /runtime/views/
COPY public/ /runtime/public/
RUN chmod -R u=rwX,go=rX /runtime \
    && mkdir /data

# Distroless: Node and its libraries, with no shell, npm or package manager.
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe AS runtime

# The base image starts as another user, which would own /app.
USER 0:0
WORKDIR /app

# Root owns the application, so the running process can't change it. Only /app/data is writable.
COPY --from=server-deps /app/node_modules ./node_modules
COPY --from=server-deps /runtime/ ./
COPY --from=client-builder /app/dist/ ./dist/
COPY --from=server-deps --chown=1000:1000 /data ./data

ENV PATH=/nodejs/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production \
    TAPBOARD_HOST=0.0.0.0 \
    PORT=3005 \
    DATA_DIR=/app/data

LABEL org.opencontainers.image.source=https://github.com/joe-cole1/tapboard \
    org.opencontainers.image.licenses=MIT

USER 1000:1000

EXPOSE 3005
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=12 CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.TAPBOARD_PORT || process.env.PORT || 3005}/healthz`, { signal: AbortSignal.timeout(2500) }).then((response) => process.exit(response.status === 200 ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT []
CMD ["node", "src/main.ts"]
