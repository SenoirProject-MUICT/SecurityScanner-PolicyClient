import { parseArgs } from 'node:util'
import { resolve4 } from 'node:dns/promises'
import { buildSettings, isPublicIp, parseAddress } from './config.mjs'
import { fail } from './release.mjs'

const stop = message => fail('question', message)
const yes = answer => /^(y|yes)$/i.test(answer)
const labels = {
  own: "Encrypted with Zentra's own certificate",
  auto: 'Automatic HTTPS',
  http: 'Not encrypted',
}

export async function questions({ args, ip, addresses, ask, print, lookup = resolve4 }) {
  const string = { type: 'string' }
  const boolean = { type: 'boolean' }
  const { values } = parseArgs({ args, options: {
    address: string, https: string, yes: boolean, 'accept-no-encryption': boolean,
  } })
  const automatic = values.yes
  let input = values.address ?? (automatic ? ip : undefined)
  async function selectHost() {
    while (true) {
      if (input === undefined) {
        print(`Step 1 of 2: Web address

  Type the address people will use, for example  zentra.company.com
  No domain yet? Press Enter to use this server's IP address: ${ip}
  You can add a domain later.`)
        if (!isPublicIp(ip)) print('  On a cloud server, type its public address instead.')
        input = (await ask('  Address: ')) || ip
      }
      let parsed
      try { parsed = parseAddress(input) } catch (error) {
        if (automatic || values.address !== undefined) stop(error.message)
        print(error.message)
        input = undefined
        continue
      }
      const { host, isIp } = parsed
      if (isIp) {
        if (addresses.includes(host) || automatic ||
          yes(await ask(`This server doesn't have the address ${host}. On a cloud server that can be right. Use it anyway? [y/N] `))) return parsed
        input = undefined
        continue
      }
      print(`Step 2 of 2: Secure connection (HTTPS) for ${host}

  1) Automatic (recommended)
     Free certificate, renewed by itself. The internet must be able to
     reach this server on ports 80 and 443.`)
      let records
      try { records = await lookup(host) } catch { records = [] }
      if (records.length && records.every(record => addresses.includes(record))) return parsed
      const reason = records.length ? `${host} points to ${records.join(', ')}, not to this server (${ip}).`
        : `Zentra could not find ${host}. Check its DNS settings.`
      if (automatic) stop(reason)
      print(reason)
      const action = await ask('1) Check again  2) Other address  3) Use the IP address for now: ')
      if (action === '2') input = undefined
      if (action === '3') input = ip
    }
  }

  const { host: address, isIp } = await selectHost()
  const requested = values.https
  if (requested !== undefined && !(isIp ? ['own', 'off'] : ['auto']).includes(requested)) {
    stop('Use --https auto for a domain or --https own for an IP address.')
  }
  let connection = isIp ? 'own' : 'auto'
  if (isIp && isPublicIp(address)) {
    const notice = `${address} is a public internet address, so Zentra uses encryption here.`
    if (requested === 'off') stop(notice)
    print(notice)
  } else if (isIp) {
    let choice = requested === 'off' ? '2' : requested || automatic ? '1' : undefined
    while (true) {
      if (!choice) {
        print(`Step 2 of 2: Connection

  1) Encrypted (recommended)
     Zentra makes its own certificate. Browsers show a warning the first
     time, because they don't know it.

  2) Not encrypted
     For testing, or a network you fully trust. Others on the network can
     read passwords and everything else.`)
        choice = (await ask('  Choose 1 or 2 [1]: ')) || '1'
      }
      if (choice === '1') break
      if (choice === '2') {
        print(`  Without encryption:
   - Passwords and the setup code can be read by others on the network.
   - API keys are refused.
   - Copy buttons don't work. You can still select text and copy it.
   - GitHub can't send changes. Zentra checks for them every hour.
   - Email can't be connected.`)
        if (automatic && !values['accept-no-encryption']) stop('Add --accept-no-encryption to use HTTP.')
        if (values['accept-no-encryption'] || await ask('  Type  yes  to continue without encryption, or press Enter to go back: ') === 'yes') {
          connection = 'http'
          break
        }
      }
      choice = undefined
    }
  }
  const settings = buildSettings({ address, connection })
  print(`Ready to install

  Address      ${settings.SITE_URL}
  Connection   ${labels[connection]}
  Data         /var/lib/docker/volumes (kept when you update)`)
  if (!automatic && !yes((await ask('  Start? [Y/n] ')) || 'y')) return null
  return { address, connection }
}
