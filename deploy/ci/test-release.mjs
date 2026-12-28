// How a release file differs in the CI test release: the images stack.sh built, the pinned images
// already on the runner (the cache keeps their local tag, not their digest), and ports on the
// runner's main address only. Change nothing else: 0.0.0.0 also means "listen here" in a container.
import { pinnedImages } from './images.mjs'

export function testFile(name, text, ip) {
  if (name === 'compose.yml') {
    for (const image of pinnedImages(text)) text = text.replaceAll(image.ref, image.image)
  }
  const local = text.replace(/\$\{ZENTRA_\w+_IMAGE:-(zentra-\w+:dev)\}/g, '$1')
  return name === 'compose.ports.yml' ? local.replaceAll(':-0.0.0.0}', `:-${ip}}`) : local
}
