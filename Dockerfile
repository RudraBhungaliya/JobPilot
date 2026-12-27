# The API with its workers, and the Chromium that fills in applications.
FROM node:22-bookworm-slim
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Prisma needs OpenSSL, and visits to employers' sites need the certificates.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@11.1.2
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/database/package.json packages/database/
RUN pnpm install --frozen-lockfile --filter JobPilot --filter @jobpilot/server --filter @jobpilot/database
RUN pnpm exec playwright install --with-deps --only-shell chromium && rm -rf /var/lib/apt/lists/*
COPY packages/database packages/database
COPY apps/server apps/server
RUN pnpm build:server
ENV NODE_ENV=production HOST=0.0.0.0
# Uploads are kept in "uploads" below this folder. Node runs directly, so that it receives SIGTERM.
WORKDIR /app/apps/server
CMD ["node", "dist/server.js"]
