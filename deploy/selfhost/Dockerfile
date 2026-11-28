# The one-shot setup container (setup.sh): the Convex backend's image, for its key generator, with bun and the
# source added. It deploys the functions, sets the deployment's env and builds the app into a volume Caddy serves.
FROM oven/bun:1 AS bun

FROM ghcr.io/convex/convex-backend:latest
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/doc/package.json packages/doc/
COPY packages/ui/package.json packages/ui/
COPY patches patches
RUN bun install --frozen-lockfile
COPY . .
ENTRYPOINT ["/app/deploy/selfhost/setup.sh"]
