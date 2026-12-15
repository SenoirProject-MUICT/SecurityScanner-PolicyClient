/**
 * The first-entry "Connect GitHub" offer is shown once. The choice is kept in this browser, per
 * person, rather than on the server: it is a nudge, not a setting, and a shared computer must not
 * hide it from the next person who signs in.
 */
const keyFor = (userId: string) => `zentra.githubPrompt.dismissed.${userId}`

export function isGithubPromptDismissed(userId: string): boolean {
  try { return window.localStorage.getItem(keyFor(userId)) !== null } catch { return false }
}

export function dismissGithubPrompt(userId: string) {
  try { window.localStorage.setItem(keyFor(userId), new Date().toISOString()) } catch { /* storage is blocked: the offer may show again, which is harmless */ }
}
