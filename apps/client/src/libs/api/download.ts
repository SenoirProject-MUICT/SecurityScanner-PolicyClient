/**
 * Triggers a browser file download for a finished Blob.
 * Revokes the temporary object URL after the click has been dispatched.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Extracts a plain filename from a Content-Disposition header, stripping any path segments
 * or control characters so the server cannot write outside the download folder.
 */
export function filenameFromContentDisposition(header: string | null | undefined, fallback: string): string {
  if (!header) return fallback
  const quoted = /filename="([^"]+)"/i.exec(header)?.[1]
  const unquoted = /filename=([^;\s]+)/i.exec(header)?.[1]
  const raw = (quoted ?? unquoted ?? '').trim()
  if (!raw) return fallback
  // Strip any directory separators and control characters.
  const base = raw.split(/[\\/]/).at(-1) ?? ''
  const cleaned = [...base].filter((ch) => {
    const code = ch.charCodeAt(0)
    return code >= 0x20 && code !== 0x7f
  }).join('').trim()
  return cleaned || fallback
}
