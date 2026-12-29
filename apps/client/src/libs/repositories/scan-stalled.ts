/** A scan still marked as scanning after this long is treated as stalled: its webhook may never arrive. */
export const SCAN_STALLED_AFTER_MS = 30 * 60 * 1000

export const SCAN_STALLED_NOTICE = 'No result from GitHub yet. It has been over 30 minutes since this scan started.'

export type ScannableRun = {
  status: string
  started_at?: string | null
  created_at?: string | null
}

/** True when a scan is still marked scanning but started more than 30 minutes ago. */
export function scanIsStalled(scan: ScannableRun | undefined, now = Date.now()) {
  if (!scan || scan.status === 'completed') return false
  const started = Date.parse(scan.started_at ?? scan.created_at ?? '')
  return Number.isFinite(started) && now - started > SCAN_STALLED_AFTER_MS
}

/** A finished scan can be run again, and so can one that has been scanning for over 30 minutes. */
export function scanCanBeRunAgain(scan: ScannableRun | undefined, now = Date.now()) {
  if (!scan) return false
  return scan.status === 'completed' || scanIsStalled(scan, now)
}
