// Replaced at build time (see vite.config.ts): the version in the repository's package.json, and
// how this copy is labelled, "v1.2.0" on a release or "dev (abc1234)" anywhere else.
declare const __APP_VERSION__: string
declare const __APP_BUILD_LABEL__: string
export const APP_VERSION = __APP_VERSION__
export const APP_BUILD_LABEL = __APP_BUILD_LABEL__

export function isNewerVersion(version: string, than: string) {
  const [a, b] = [version, than].map((value) => value.split('.').map(Number))
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] > b[index]
  return false
}
