# syntax=docker/dockerfile:1

# The image of one server app (docs/adr/0063).
#
# The app is built first, outside Docker. The build context is that app's
# build output and nothing else, so no other file of the repository can end
# up in an image:
#
#   pnpm nx build migrator
#   docker build -f deploy/docker/node-app.Dockerfile -t hk/migrator dist/apps/migrator
#
# The build output holds the app's own code as one file (main.js), the
# package.json and lockfile of the npm packages that file loads, and the
# app's other files (for the migrator, the migrations).

# Both stages start from the same Node as .nvmrc, on Debian, named by
# digest: a tag can be moved. Dependabot proposes the next one.

# Installs the npm packages. pnpm stays in this stage.
FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS packages
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable pnpm
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Exactly what the lockfile says, without development packages. pnpm runs
# no install script of a package unless pnpm-workspace.yaml allows it.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile

FROM node:24.23.0-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143
ENV NODE_ENV=production
WORKDIR /app
COPY --from=packages /app/node_modules ./node_modules
COPY . .
# The image's own unprivileged user. Nothing in /app is writable by it.
USER node
# Source maps, so that an error in the log names the line of our source.
CMD ["node", "--enable-source-maps", "main.js"]
