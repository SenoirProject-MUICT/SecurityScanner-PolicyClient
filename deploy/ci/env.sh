# Sourced by the packaging checks: throwaway secrets for one run, never printed.
export SITE_URL=https://zentra.test ZENTRA_SITE_ADDRESS=https://zentra.test ZENTRA_CONNECTION=own
for key in DB_PASSWORD AUTH_DB_PASSWORD STORAGE_DB_PASSWORD REST_DB_PASSWORD JWT_SECRET \
  JOIN_CODE_ENCRYPTION_KEY EMAIL_ENCRYPTION_KEY; do
  export "$key=$(openssl rand -hex 32)"
done

token() {
  node - "$1" <<'JS'
const { createHmac } = require('node:crypto')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const claims = { role: process.argv[2], iss: 'supabase', exp: Math.floor(Date.now()/1000) + 3600 }
const data = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode(claims)
console.log(data + '.' + createHmac('sha256', process.env.JWT_SECRET).update(data).digest('base64url'))
JS
}
ANON_KEY=$(token anon)
SERVICE_ROLE_KEY=$(token service_role)
export ANON_KEY SERVICE_ROLE_KEY
