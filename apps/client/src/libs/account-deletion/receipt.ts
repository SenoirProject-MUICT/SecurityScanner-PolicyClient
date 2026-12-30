/** The private status receipt from accepting account deletion. Kept out of the URL and cleared on sign-in. */
const RECEIPT_KEY = 'zentra.account-deletion.receipt'

export type AccountDeletionReceipt = {
  statusToken: string
  expiresAt: string
}

export function saveAccountDeletionReceipt(receipt: AccountDeletionReceipt): void {
  try {
    window.sessionStorage.setItem(RECEIPT_KEY, JSON.stringify(receipt))
  } catch { /* the page still shows the signed-out state without a receipt */ }
}

export function readAccountDeletionReceipt(): AccountDeletionReceipt | null {
  try {
    const raw = window.sessionStorage.getItem(RECEIPT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AccountDeletionReceipt>
    if (typeof parsed.statusToken !== 'string' || typeof parsed.expiresAt !== 'string') return null
    if (Date.parse(parsed.expiresAt) <= Date.now()) return null
    return { statusToken: parsed.statusToken, expiresAt: parsed.expiresAt }
  } catch {
    return null
  }
}

export function clearAccountDeletionReceipt(): void {
  try {
    window.sessionStorage.removeItem(RECEIPT_KEY)
  } catch { /* nothing stored */ }
}
