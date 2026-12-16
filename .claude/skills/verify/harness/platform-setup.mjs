// Test stacks only: finish first-run setup so the app opens normally, or put it back to "setup needed".
//   node platform-setup.mjs done            a verify-only account becomes the Platform owner (if none yet)
//   node platform-setup.mjs fresh [CODE]    remove the owner; with CODE, that code (hashed) is the setup code
// Needs SB_API_URL and SB_SERVICE_ROLE_KEY of a THROWAWAY project (up.sh passes them).
import { createHash } from 'node:crypto'

const [mode, code] = process.argv.slice(2)
const url = process.env.SB_API_URL
const key = process.env.SB_SERVICE_ROLE_KEY
if (!url || !key || !['done', 'fresh'].includes(mode)) {
  console.error('Usage: SB_API_URL=… SB_SERVICE_ROLE_KEY=… node platform-setup.mjs done|fresh [CODE]')
  process.exit(2)
}
const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
const OWNER_EMAIL = 'platform-owner@verify.test'

async function call(path, init = {}) {
  const response = await fetch(`${url}${path}`, { ...init, headers: { ...headers, ...init.headers } })
  const body = await response.text()
  return { ok: response.ok, status: response.status, json: body ? JSON.parse(body) : null }
}

async function ownerAccount() {
  const created = await call('/auth/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify({ email: OWNER_EMAIL, password: `verify-${crypto.randomUUID()}`, email_confirm: true, user_metadata: { full_name: 'Verify platform owner' } }),
  })
  if (created.ok) return created.json.id
  const listed = await call('/auth/v1/admin/users?per_page=1000')
  const found = listed.json?.users?.find((user) => user.email === OWNER_EMAIL)
  if (!found) throw new Error(`Could not create the verify platform owner (${created.status}).`)
  return found.id
}

const hash = (value) => createHash('sha256').update(value.replace(/[\s-]/g, '').toUpperCase()).digest('hex')
const now = new Date().toISOString()
let update
if (mode === 'done') {
  const ownerId = await ownerAccount()
  update = await call('/rest/v1/platform_setup?singleton=eq.true&owner_id=is.null', {
    method: 'PATCH',
    body: JSON.stringify({ owner_id: ownerId, claimed_at: now, setup_code_hash: null, setup_code_expires_at: null, updated_at: now }),
  })
} else {
  const expires = new Date(Date.now() + 24 * 3600_000).toISOString()
  update = await call('/rest/v1/platform_setup?singleton=eq.true', {
    method: 'PATCH',
    body: JSON.stringify({ owner_id: null, claimed_at: null, setup_code_hash: code ? hash(code) : null, setup_code_expires_at: code ? expires : null, updated_at: now }),
  })
}
if (!update.ok) {
  console.error(`platform_setup update failed (${update.status}).`)
  process.exit(1)
}
console.log(`Platform setup: ${mode}`)
