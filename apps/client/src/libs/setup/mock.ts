import { ApiError } from '@/libs/api/client'
import { simulateMockLoading } from '@/libs/mock-delay'
import type { GithubSetupStatus, PlatformMe, SetupService, SetupState } from './types'

/**
 * The mock keeps setup in localStorage so the wizard can be driven without a server. Anything but
 * 'required' or 'unreachable' means setup is done, so every existing mock test is unaffected.
 *   zentra.mock.setup           'required' | 'unreachable' | (anything else = done)
 *   zentra.mock.setup.accounts  '1' = accounts already exist (verify-code says hasAccounts)
 *   zentra.mock.setup.owner     the user id that claimed
 *   zentra.mock.setup.github    'ok' (default) | 'server' | 'already' | 'fail', and 'connected' once created
 * Special codes: RATE-RATE-RATE-RATE answers 429, TAKE-TAKE-TAKE-TAKE 404, SWAP-SWAP-SWAP-SWAP is
 * valid to check but refused at the claim (400), RACE-RACE-RACE-RACE likewise with 404. Any other
 * code but ABCD-EFGH-JKMN-PQRS answers 400.
 */
const SETUP = 'zentra.mock.setup'
const VALID = 'ABCDEFGHJKMNPQRS'
const WRONG = 'That setup code is wrong or has expired. Check the terminal running "pnpm start".'
const RATE_LIMIT_SECONDS = 75

const read = (key: string) => { try { return window.localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string) => { try { window.localStorage.setItem(key, value) } catch { /* private mode: the mock stays as it was */ } }
const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '')
const notFound = () => new ApiError('Not Found', 404)
const currentUserId = () => { try { return (JSON.parse(read('policy-desk.mock-auth.v1') ?? 'null') as { id?: string } | null)?.id ?? null } catch { return null } }

function state(): SetupState | 'unreachable' {
  const value = read(SETUP)
  return value === 'required' || value === 'unreachable' ? value : 'done'
}

function check(code: string) {
  if (state() !== 'required') throw notFound()
  const value = plain(code)
  if (value === 'RATERATERATERATE') throw new ApiError('Too many wrong setup codes. Try again in a few minutes.', 429, { retryAfterSeconds: RATE_LIMIT_SECONDS })
  if (value === 'TAKETAKETAKETAKE') { write(SETUP, 'done'); throw notFound() }
  if (value !== VALID && value !== 'SWAPSWAPSWAPSWAP' && value !== 'RACERACERACERACE') throw new ApiError(WRONG, 400)
  return value
}

export const mockSetupService: SetupService = {
  async getState() {
    await simulateMockLoading()
    const value = state()
    if (value === 'unreachable') throw new ApiError('Could not reach Zentra. Check your connection and try again.', 0)
    return value
  },
  async verifyCode(code) {
    await simulateMockLoading()
    check(code)
    return { hasAccounts: read(`${SETUP}.accounts`) === '1' }
  },
  async claim(code) {
    await simulateMockLoading()
    const userId = currentUserId()
    if (!userId) throw new ApiError('Not signed in.', 401)
    const value = check(code)
    if (value === 'SWAPSWAPSWAPSWAP') throw new ApiError(WRONG, 400)
    if (value === 'RACERACERACERACE') { write(SETUP, 'done'); throw notFound() }
    write(SETUP, 'done')
    write(`${SETUP}.owner`, userId)
    return { isPlatformOwner: true, setupCompleted: true }
  },
  async getMe(): Promise<PlatformMe> {
    await simulateMockLoading()
    const userId = currentUserId()
    if (!userId) throw new ApiError('Not signed in.', 401)
    return { isPlatformOwner: read(`${SETUP}.owner`) === userId, setupCompleted: state() === 'done' }
  },
  async getGithubStatus(): Promise<GithubSetupStatus> {
    await simulateMockLoading('github-status')
    if (read(`${SETUP}.github`) === 'server') return { configured: true, source: 'server_settings' }
    if (read(`${SETUP}.github.created`) === '1') return { configured: true, source: 'in_app' }
    return { configured: false, source: null }
  },
  async startGithub() {
    await simulateMockLoading()
    const behaviour = read(`${SETUP}.github`)
    if (behaviour === 'fail') throw new ApiError('GitHub setup could not be started. Try again.', 503)
    if (behaviour === 'server') return { kind: 'exists', source: 'server_settings' }
    if (behaviour === 'already') return { kind: 'exists', source: 'in_app' }
    write(`${SETUP}.github.created`, '1')
    return { kind: 'connected', source: 'in_app' }
  },
}
