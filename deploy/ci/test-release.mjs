// How a release file differs in the CI test release: the images stack.sh built, and ports on the
// runner's main address only. Change nothing else: 0.0.0.0 also means "listen here" in a container.
export function testFile(name, text, ip) {
  const local = text.replace(/\$\{ZENTRA_\w+_IMAGE:-(zentra-\w+:dev)\}/g, '$1')
  return name === 'compose.ports.yml' ? local.replaceAll(':-0.0.0.0}', `:-${ip}}`) : local
}
