// The pinned third-party images of deploy/compose.yml, read without dependencies so release jobs
// can call it before installing pnpm packages.
export const PINNED_IMAGE = /^(.+):([^:@]+)@sha256:([0-9a-f]{64})$/

// Skopeo's Docker transport refuses a reference with both a tag and a digest, so the source passed
// to `skopeo copy` keeps the repository and digest only.
export function digestReference(ref) {
  const match = /^(.+?)@sha256:([a-f0-9]{64})$/.exec(String(ref ?? ''))
  if (!match) throw new Error(`Image reference ${JSON.stringify(ref)} is not pinned by a sha256 digest.`)
  return `${match[1].replace(/:[^:/]+$/, '')}@sha256:${match[2]}`
}

export function pinnedImages(text) {
  const images = []
  let inServices = false
  let service = null
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (/^services:\s*$/.test(line)) {
      inServices = true
      service = null
      continue
    }
    // Any other top-level key ends the services block.
    if (/^\S/.test(line)) {
      inServices = false
      service = null
      continue
    }
    if (!inServices) continue
    const name = /^  ([A-Za-z0-9._-]+):\s*$/.exec(line)
    if (name) {
      service = name[1]
      continue
    }
    const image = /^    image:\s*(\S+)\s*$/.exec(line)
    if (!image || !service) continue
    const match = PINNED_IMAGE.exec(image[1])
    if (!match) continue
    images.push({
      service,
      ref: image[1],
      image: `${match[1]}:${match[2]}`,
      tag: match[2],
      digest: match[3],
    })
  }
  return images
}
