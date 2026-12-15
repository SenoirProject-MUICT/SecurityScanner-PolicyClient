export { cn } from 'cn'

export function getInitials(value: string) {
  return value.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => [...part][0].toUpperCase()).join('')
}

/** Only http(s), blob and image data URLs may be an <img> source; anything else (javascript:, other data:) is dropped. */
export function safeImageUrl(url: string | null | undefined): string {
  if (!url) return ''
  const lower = url.toLowerCase()
  const allowed = lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('blob:')
    || lower.startsWith('data:image/png;base64,') || lower.startsWith('data:image/jpeg;base64,') || lower.startsWith('data:image/webp;base64,')
  if (!allowed) return ''
  try { return encodeURI(decodeURI(url)) } catch { return '' }
}
