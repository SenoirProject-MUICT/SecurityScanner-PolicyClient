/**
 * Marks "this tab claimed setup and is still on steps 3-4", so a reload resumes there. It holds the
 * user id and the step, never the setup code.
 */
const KEY = 'zentra.setup.finish'
export type FinishFlag = { userId: string; step: 'github' | 'done' }

export function readFinishFlag(): FinishFlag | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as Partial<FinishFlag> | null
    return value && typeof value.userId === 'string' && (value.step === 'github' || value.step === 'done') ? { userId: value.userId, step: value.step } : null
  } catch { return null }
}
export function writeFinishFlag(flag: FinishFlag) {
  try { window.sessionStorage.setItem(KEY, JSON.stringify(flag)) } catch { /* no storage: a reload cannot resume */ }
}
export function clearFinishFlag() {
  try { window.sessionStorage.removeItem(KEY) } catch { /* nothing to clear */ }
}
