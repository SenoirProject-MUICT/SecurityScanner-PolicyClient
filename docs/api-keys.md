# Running the API safely

For the person who runs the server. To get, use, replace and revoke a key, see [Get your policies in one call](help/api/README.md#get-a-key); for the paginated list, see [Read policies a page at a time](help/api/list.md).

A key belongs to one workspace and only reads it. It is not a user session, and a user session token is not accepted on the scanner route (the paginated list accepts both). A scanner scope is exclusive: the API and the database both refuse a key that mixes it with another scope. Only the key's SHA-256 is stored. Expiry is enforced by the database too (the column is `NOT NULL` and at most 731 days after creation), as is the limit of 25 active keys per workspace.

## Key format

```text
pdk_live_<43 characters of URL-safe base64>     e.g. pdk_live_Qk3v...  (32 random bytes)
```

The fixed `pdk_live_` prefix makes a leaked key easy to find with secret scanners (for example a GitHub secret-scanning custom pattern `pdk_live_[A-Za-z0-9_-]{43}`). Lists show only the prefix plus 4 characters of the secret (`pdk_live_Qk3v`) so you can tell keys apart.

## Transport security: HTTPS only

A key is a bearer secret: anyone who can read one request can replay it. The API therefore **refuses a key sent over plain HTTP** (`400`, "API keys must be sent over HTTPS.") unless the connection comes from this computer itself (`127.0.0.1` or `::1`, for example a TLS proxy running beside the API). Nothing is looked up for a refused request.

- Put a TLS-terminating reverse proxy (or your platform's HTTPS endpoint) in front of the API and call it with `https://`. A proxy on the same machine as the API works as is.
- `pnpm start` with the network option serves the API over plain HTTP on your LAN, so keys are refused there (it prints a warning). Use a TLS proxy for external tools, or run them on the same computer.
- `POLICYDESK_API_KEY_REQUIRE_TLS=false` switches the check off. Do that only on a network you fully trust, or when TLS is terminated by a proxy on *another* machine; the API cannot see that and will otherwise refuse the proxy's plain-HTTP hop.

## Client address and proxy headers

Limits and logs use the address of the socket peer. The one exception is a server install: the API takes the visitor's address and "this was HTTPS" from the web server set in `POLICYDESK_TRUSTED_WEB_SERVER`, and from nobody else (see "Server installs" in `apps/backend/README.md`). `pnpm start` and `pnpm backend` run uvicorn with `--no-proxy-headers`, so a caller cannot choose its own address with `X-Forwarded-For`. If you run uvicorn another way, do not enable proxy headers for traffic that reaches the API directly; trust forwarded headers only from a proxy you operate that overwrites them (`--forwarded-allow-ips` set to that proxy's address, never `*`).

## Operations notes

- `POLICYDESK_API_KEY_FAILURES_PER_KEY` (default 60) is how many times the same rejected key may be sent from one client address in the rate-limit window (`POLICYDESK_RATE_LIMIT_WINDOW_SECONDS`, 15 minutes) before it gets `429`. A valid key is never counted. Like the sign-in limits, the counters live in the API process's memory.
- The table `public.api_keys` has row level security on, no policies, and no privileges for `anon` or `authenticated`: only the API's service role can read it, so `key_hash` is never reachable from a browser or the data API.
- `POLICYDESK_API_KEY_REQUESTS_PER_MINUTE` (default 120) and `POLICYDESK_SCANNER_POLICY_REQUESTS_PER_MINUTE` (default 30) are how many requests one key may make per minute on the paginated list and on the scanner endpoint (separate counters, `429` with `Retry-After` over the limit). The window slides: a request stops counting 60 seconds after it was made, so a `429` clears within a minute. A request that was refused before it did any work does not count: a bad, revoked or expired key, a key without the scope (`403`), a status a key may not read (`403`) and invalid parameters (`422`). Everything after that counts, including `200`, `304`, `413` (a workspace too large for one response) and `5xx`, because that request already read the policies. A workspace that stays over the size limit therefore gets `413` until the key has used its allowance, then `429` until older requests leave the 60-second window; use the paginated endpoint for such a workspace. The counters live in the API process's memory, so with several workers the limit is multiplied.
- Each successful key request writes one log line (`API key request … key_id=… workspace_id=… route=… status=… policy_count=…`), never the key or its hash.
- Not done yet (follow-ups): a durable usage record and an audit-log entry per key event.
- `POLICYDESK_API_KEY_MAX_CONCURRENT_LOOKUPS` (default 16) is how many key lookups may run at once; more get `429` with `Retry-After: 1` ("The API is busy"). This bounds what a flood of invented keys can cost the database. `lastUsedAt` is updated at most once every 5 minutes per key.
