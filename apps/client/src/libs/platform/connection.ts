export const ADDRESS_COMMAND = 'sudo zentra address'
export const UNENCRYPTED_OWNER_TEXT = 'Others on this network can read passwords and everything people open here.'

/** Loopback is this computer, including IPv6 hosts as printed by a URL. */
export function isLoopbackHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (clean === 'localhost' || clean === '::1') return true
  const parts = clean.split('.')
  return parts.length === 4 && parts[0] === '127'
    && parts.every((part) => /^[0-9]{1,3}$/.test(part) && Number(part) <= 255)
}

export function isUnencryptedPage(): boolean {
  return typeof window !== 'undefined' && window.location.protocol === 'http:'
    && !isLoopbackHostname(window.location.hostname)
}

/** An IPv4 or IPv6 literal, as printed in a URL hostname (IPv6 may keep its brackets). */
export function isIpAddressHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (clean.includes(':')) return /^[0-9a-f:]+$/.test(clean) && clean.split(':').length >= 3
  const parts = clean.split('.')
  return parts.length === 4
    && parts.every((part) => /^[0-9]{1,3}$/.test(part) && Number(part) <= 255)
}
