/** Over plain http a key can be read on the way, except when it never leaves this computer. */
const THIS_COMPUTER = new Set(['localhost', '127.0.0.1', '[::1]'])

export const sendBlocked = (api: URL, secureContext: boolean) =>
  !secureContext || (api.protocol !== 'https:' && !THIS_COMPUTER.has(api.hostname))
