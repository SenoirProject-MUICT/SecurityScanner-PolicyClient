// The content security policy of the web container. Inline scripts are allowed by their hash, taken
// from the built index.html, so the theme script can change without anyone editing a hash by hand.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function contentSecurityPolicy(html) {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script\b[^>]*>/gi)]
    .map(([, body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`)
  return [
    "default-src 'self'",
    ["script-src 'self'", ...hashes].join(' '),
    // Components set style attributes and add style elements at run time.
    "style-src 'self' 'unsafe-inline'",
    // Pictures in policy texts and from GitHub can live anywhere with HTTPS.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' data: blob:",
    // Connecting GitHub sends a form to GitHub.
    "form-action 'self' https://github.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  console.log(`header Content-Security-Policy "${contentSecurityPolicy(readFileSync(process.argv[2], 'utf8'))}"`)
}
