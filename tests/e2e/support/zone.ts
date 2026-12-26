/** Runs a pure check as a reader in `zone` would: the process time zone stands for theirs. */
export function inZone<Result>(zone: string, run: () => Result): Result {
  const before = process.env.TZ
  process.env.TZ = zone
  try { return run() } finally {
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
  }
}
