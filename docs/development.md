# Project layout and commands

For people who change the code. Start with [CONTRIBUTING.md](../CONTRIBUTING.md): branches and commits, running the tests, reading a test report and changing the database.

## Structure

- [`apps/client`](../apps/client) — React 19, TypeScript, Vite application. It uses TanStack Query for API caching and supports local mock mode.
- [`apps/backend/src/policydesk_api`](../apps/backend/src/policydesk_api) — FastAPI application and the only server-side application integration with Supabase.
- [`apps/backend/supabase`](../apps/backend/supabase) — Supabase schema, versioned migrations, and local CLI configuration.
- `docs` — setup, help pages, [releasing](releasing.md) and [screenshots](screenshots.md).

## Common commands

- `pnpm start` — set up as needed and run the whole application.
- `pnpm start --lan` — the same, reachable from your network ([details](install.md#open-it-on-your-phone-or-another-computer)).
- `pnpm start --setup-only` — set up and start the database without running the API and web client.
- `pnpm stop` — stop the local database and keep its data.
- `pnpm update-app` — update to the latest release ([details](updating.md)).
- `pnpm dev:all` — run the client and API only, with the settings already in the `.env` files.
- `pnpm dev` — run the client dev server. Set `VITE_DATA_MODE=mock` to use sample data with no backend.
- `pnpm install:all` — install frontend and backend dependencies without starting anything.
- `pnpm lint` — lint the client.
- `pnpm test:visual` — compare screenshots of the client with the approved images; needs Docker ([details](visual-testing.md)).
- `pnpm build` — type-check and build the client.
- `pnpm supabase status` — inspect the local Supabase stack. It prints local keys.
- `pnpm supabase start --network-id supabase_loopback_policies-client -x realtime,storage-api,imgproxy,edge-runtime,logflare,vector,supavisor` — run after `pnpm stop` to also get Supabase Studio at <http://localhost:54323>. It downloads about 1.4 GB more and prints local keys.
- `pnpm --filter @policydesk/backend db:push` — apply pending migrations to a linked hosted project (review the target before running).
- `uv sync --project apps/backend` — optional alternative for installing FastAPI dependencies with uv.
- `pnpm --filter @policydesk/backend api:dev` — run the FastAPI development server.

For backend boundaries and local API setup, see [the backend guide](../apps/backend/README.md).
