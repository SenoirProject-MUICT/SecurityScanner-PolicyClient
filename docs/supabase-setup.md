# Configure the backend and Supabase

This page is for a **hosted** Supabase project. To run everything on your own computer instead, follow [Install and run Zentra](install.md); nothing here is needed.

The browser talks only to the FastAPI service. FastAPI proxies authentication and handles policy, label, and workspace-member requests; Supabase stores the data and enforces tenant access with RLS. No Supabase credentials or Edge Functions are needed in the browser.

## Configure FastAPI

Copy `apps/backend/.env.example` to `apps/backend/.env` and fill in:

```env
POLICYDESK_CORS_ORIGINS=["http://localhost:5173"]
POLICYDESK_SUPABASE_URL=https://your-project.supabase.co
POLICYDESK_SUPABASE_ANON_KEY=your-publishable-or-anon-key
POLICYDESK_SUPABASE_SERVICE_ROLE_KEY=your-service-role-secret
POLICYDESK_APP_BASE_URL=http://localhost:5173
```

Keep the service role key only in the backend environment. It bypasses RLS and is used for workspace membership operations after FastAPI verifies the user and checks their membership role.

With Python 3.12 or newer installed, run from the repository root:

```sh
pnpm start
```

Because the Supabase URL is not a local address, this installs the dependencies and runs the API, web client and [scheduled jobs](../apps/backend/README.md#scheduled-jobs) without Docker or applying migrations. Apply the schema (below) before signing in.

The API starts at `http://localhost:8000`; its documentation is at `http://localhost:8000/docs`.

## Point the client at the API

Set `apps/client/.env`:

```env
VITE_DATA_MODE=production
VITE_API_BASE_URL=http://localhost:8000/api/v1
```

Restart Vite after editing the file. For sample data, set `VITE_DATA_MODE=mock`; mock mode runs entirely in the browser.

## Apply the Supabase schema

The Supabase CLI is a project dependency (`pnpm install`). On macOS, Linux, or Windows, run from the repository root:

```sh
pnpm supabase login
pnpm supabase link --project-ref your-project-ref
pnpm supabase migration list --linked
pnpm supabase db push --dry-run --linked   # review what would change
pnpm supabase db push --linked
```

On Windows you can use the guarded script instead, which needs the [Supabase CLI](https://supabase.com/docs/guides/cli) installed on your `PATH`:

```powershell
./scripts/setup-supabase.ps1 -ProjectRef "your-project-ref"
```

The script links the selected project, displays migration history, and previews pending migrations. It asks you to type `APPLY` before applying them. Configure `POLICYDESK_APP_BASE_URL` in the backend environment and add that URL to Supabase Auth's allowed redirect URLs for invitation links.

In the Supabase dashboard, also turn on the Auth setting that requires the current password when a password is changed. Zentra checks the current password itself, so this is a second lock: it stops a signed-in token from setting a new password directly at Supabase Auth.

The initial migration is a schema baseline. If migration history does not match the schema already in Supabase, stop and reconcile it before applying anything. Do not apply `apps/backend/supabase/schema.sql` and the migrations as separate setup paths.
