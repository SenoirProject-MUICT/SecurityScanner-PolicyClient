const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/** Allows only absolute https:// URLs for untrusted external link targets. */
export function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

/**
 * Validates the GitHub App manifest registration POST target.
 * Production deployments allow only https://github.com (or *.github.com) /settings/apps/new;
 * loopback pages also allow local fake-GitHub test servers on http://localhost or http://127.0.0.1.
 */
export function safeGithubManifestUrl(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const parsed = new URL(value)
    if (!parsed.pathname.endsWith('/settings/apps/new')) return null
    if (parsed.protocol === 'https:' && (parsed.hostname === 'github.com' || parsed.hostname.endsWith('.github.com'))) {
      return parsed.toString()
    }
    const onLoopback = typeof window !== 'undefined' && LOOPBACK_HOSTS.has(window.location.hostname)
    if (onLoopback && parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}
