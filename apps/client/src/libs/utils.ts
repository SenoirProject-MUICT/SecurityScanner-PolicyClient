export { cn } from 'cn'

export function getInitials(value: string) {
  return value.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => [...part][0].toUpperCase()).join('')
}

/** Only http(s), blob and image data URLs may be an <img> source; anything else (javascript:, other data:) is dropped. */
export function safeImageUrl(url: string | null | undefined): string {
  if (!url) return ''
  if (/^(https?:\/\/|blob:|data:image\/(png|jpeg|webp);base64,)/i.test(url)) return url
  return ''
}
