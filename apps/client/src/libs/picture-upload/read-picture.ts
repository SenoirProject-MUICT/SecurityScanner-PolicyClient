/** Checks a chosen file before the crop opens. The server checks again: this only spares people a wasted upload. */

export const MAX_SOURCE_BYTES = 10 * 1024 * 1024
/** The server's own limits on pixels. */
const MAX_JPEG_PIXELS = 50_000_000
const MAX_OTHER_PIXELS = 16_000_000

export type Size = { width: number; height: number }

export type Picture = Size & {
  /** Shown in the crop area. */
  url: string
  /** Decoded upright (EXIF orientation applied), for the previews and the saved file. */
  bitmap: ImageBitmap
  /** Some of it can be seen through. */
  transparent: boolean
}

type Kind = 'image/png' | 'image/jpeg' | 'image/webp' | 'heic' | null

function sniff(head: Uint8Array): Kind {
  const text = String.fromCharCode(...head)
  if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp'
  if (text.slice(4, 8) === 'ftyp' && /^(hei|hev|mif1|msf1)/.test(text.slice(8, 12))) return 'heic'
  return null
}

const count = (value: number) => value.toLocaleString('en-US')

/** Looks at up to a few hundred pixels a side: enough to find any see-through part. */
function hasSeeThrough(bitmap: ImageBitmap) {
  const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return false
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  for (let alpha = 3; alpha < data.length; alpha += 4) if (data[alpha] < 250) return true
  return false
}

/** The picture ready to crop, or the sentence that says why it cannot be used. */
export async function readPicture(file: File, minimum: Size): Promise<{ picture: Picture } | { error: string }> {
  const damaged = { error: `We couldn’t open “${file.name}”. The file may be damaged. Try another picture.` }
  let head: ArrayBuffer
  try {
    head = await file.slice(0, 16).arrayBuffer()
  } catch {
    // A dropped folder, or a file moved or deleted since it was picked.
    return damaged
  }
  const kind = sniff(new Uint8Array(head))
  if (kind === 'heic' || /\.(heic|heif)$/i.test(file.name)) return { error: `“${file.name}” is a HEIC picture. Zentra takes PNG, JPEG or WebP.` }
  if (file.size > MAX_SOURCE_BYTES) return { error: `That file is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Choose one up to 10 MB.` }
  if (!kind) {
    const claimsPicture = /^image\/(png|jpeg|webp)$/.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)
    return claimsPicture ? damaged : { error: `“${file.name}” is not a picture Zentra can take. Choose a PNG, JPEG or WebP picture.` }
  }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return damaged
  }
  const { width, height } = bitmap
  const tooMany = width * height > (kind === 'image/jpeg' ? MAX_JPEG_PIXELS : MAX_OTHER_PIXELS)
  const tooSmall = width < minimum.width || height < minimum.height
  if (tooMany || tooSmall) {
    bitmap.close()
    return {
      error: tooMany
        ? `That picture is ${count(width)} × ${count(height)} pixels. Choose a smaller one.`
        : `That picture is ${count(width)} × ${count(height)} pixels and would look blurry. Choose one of at least ${minimum.width} × ${minimum.height}.`,
    }
  }
  const transparent = kind !== 'image/jpeg' && hasSeeThrough(bitmap)
  return { picture: { width, height, bitmap, transparent, url: URL.createObjectURL(file) } }
}
