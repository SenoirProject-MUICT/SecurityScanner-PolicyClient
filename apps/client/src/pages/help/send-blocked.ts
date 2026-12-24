/** Over plain http a key can be read on the way, except when it never leaves this computer. */
const THIS_COMPUTER = new Set(['localhost', '127.0.0.1', '[::1]'])

export const sendBlocked = (api: URL, page: Pick<URL, 'hostname'>, secureContext: boolean) => {
  if (!secureContext) return true
  // “This computer” is the visitor’s: right only when the page runs there too.
  if (THIS_COMPUTER.has(api.hostname)) return !THIS_COMPUTER.has(page.hostname)
  return api.protocol !== 'https:'
}
