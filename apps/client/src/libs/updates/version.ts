// Vite supplies the contained release version for comparisons and a label for this build.
declare const __APP_VERSION__: string
declare const __APP_BUILD_LABEL__: string
export const APP_VERSION = __APP_VERSION__
export const APP_BUILD_LABEL = __APP_BUILD_LABEL__

export function isNewerVersion(version: string, than: string) {
  const [a, b] = [version, than].map((value) => value.split('.').map(Number))
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] > b[index]
  return false
}
