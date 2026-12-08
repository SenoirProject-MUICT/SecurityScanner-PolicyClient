import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { readStack, runDir } from './env'

export type Result<T = any> = { status: number; body: T }

function stack() {
  const env = readStack()
  if (!env) throw new Error('No verify stack is running.')
  return env
}

async function request<T>(url: string, method: string, headers: Record<string, string>, body?: unknown): Promise<Result<T>> {
  const response = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await response.text()
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T }
}

/** Calls the FastAPI API, optionally as a signed-in user. */
export function api<T = any>(method: string, route: string, token?: string, body?: unknown) {
  return request<T>(`${stack().VERIFY_API_URL}${route}`, method, token ? { authorization: `Bearer ${token}` } : {}, body)
}

/** Calls Supabase's REST gateway directly with a user's own token, bypassing the API. */
export function rest<T = any>(method: string, route: string, token: string, body?: unknown) {
  const anonKey = readFileSync(path.join(runDir, 'api.env'), 'utf8').match(/POLICYDESK_SUPABASE_ANON_KEY=(\S+)/)![1]
  return request<T>(`${stack().VERIFY_SUPABASE_URL}/rest/v1/${route}`, method, { apikey: anonKey, authorization: `Bearer ${token}`, prefer: 'return=representation' }, body)
}

const psqlArgs = () => ['exec', '-i', stack().VERIFY_DB_CONTAINER, 'psql', '-U', 'postgres', '-q', '-tA', '-F', '|', '-v', 'ON_ERROR_STOP=1']

/** Runs SQL on the local test database and returns the rows. */
export function sql(script: string) {
  return execFileSync('docker', psqlArgs(), { input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}

export const dockerPsql = psqlArgs
