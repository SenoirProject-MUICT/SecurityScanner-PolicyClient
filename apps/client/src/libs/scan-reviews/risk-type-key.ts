const MAX_LENGTH = 64

/** The same rule as the API and the `scan_risk_types` database check. */
export const isRiskTypeKey = (key: string) => key.length <= MAX_LENGTH && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(key)

/**
 * Builds the key of a custom risk type from its name. People never type it.
 * Returns '' when the name has no letter or number.
 */
export function riskTypeKey(name: string) {
  const text = name.toLowerCase().normalize('NFKD')
  const latin = text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  // Accents are marks, not letters, so "Café" stays "cafe". Capitals here only come from symbols such as ™.
  const lossy = /(?![A-Za-z0-9])[\p{L}\p{N}]/u.test(text)
  if (!latin && !lossy) return ''
  const base = /^[a-z]/.test(latin) ? latin : latin ? `risk-${latin}` : 'risk'
  const suffix = lossy ? `-${hash(name)}` : ''
  return base.slice(0, MAX_LENGTH - suffix.length).replace(/-+$/, '') + suffix
}

/** 32-bit FNV-1a: tells apart names whose letters the key cannot hold. */
function hash(name: string) {
  let value = 0x811c9dc5
  for (const byte of new TextEncoder().encode(name.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' '))) {
    value = Math.imul(value ^ byte, 0x01000193)
  }
  return (value >>> 0).toString(16).padStart(8, '0')
}
