import { apiBaseUrl } from '@/libs/api/config'

/** This server's address, which help pages show in place of the example one. */
export function serverAddress() {
  // A configured relative API address is relative to this site.
  return new URL(apiBaseUrl, window.location.origin).href.replace(/\/$/, '').replace(/\/api\/v1$/, '')
}
