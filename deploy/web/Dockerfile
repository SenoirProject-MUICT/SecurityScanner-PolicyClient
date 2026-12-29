# Build context: the repository root.
FROM docker.io/library/node:22.12.0-bookworm-slim@sha256:35531c52ce27b6575d69755c73e65d4468dba93a25644eed56dc12879cae9213 AS build
WORKDIR /src
RUN npm install -g pnpm@10.17.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/client/package.json apps/client/
COPY apps/backend/package.json apps/backend/
RUN pnpm install --frozen-lockfile --ignore-scripts --filter policydesk-monorepo --filter @policydesk/client
COPY apps/client apps/client
COPY scripts/version.mjs scripts/version.d.mts scripts/
COPY scripts/help scripts/help
COPY docs/help docs/help
COPY docs/help-th docs/help-th
COPY deploy/web/csp.mjs deploy/web/
ARG VERSION=""
# Same origin as the page, so one image works at every address.
RUN POLICYDESK_APP_VERSION="$VERSION" VITE_API_BASE_URL=/api/v1 VITE_DATA_MODE=production VITE_COMPANY_SERVER=true pnpm build \
 && node deploy/web/csp.mjs apps/client/dist/index.html > /csp.caddy

FROM docker.io/library/caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d
COPY --from=build /src/apps/client/dist /srv
COPY --from=build /csp.caddy /etc/caddy/csp.caddy
COPY deploy/web/Caddyfile /etc/caddy/Caddyfile
COPY deploy/licenses/caddy.txt deploy/licenses/caddy-docker.txt /usr/share/licenses/caddy/
RUN chown -R 10001:10001 /data /config
USER 10001:10001
