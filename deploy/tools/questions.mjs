import { parseArgs } from 'node:util'
import { resolve4 } from 'node:dns/promises'
import { buildSettings, isPublicIp, parseAddress } from './config.mjs'
import { connectionLabel, parseTrustedProxy, proxyInstructions, validateCertificate } from './https.mjs'
import { fail } from './release.mjs'

const stop = message => fail('question', message)
const yes = answer => /^(y|yes)$/i.test(answer)

export async function askConnection({ values, ip, addresses, ask, print, lookup = resolve4, previous, keepHost }) {
  const automatic = Boolean(values.yes)
  if (previous && !keepHost && automatic && values.address === undefined && values.https === undefined) return previous
  let input = values.address ?? (automatic ? previous?.address ?? ip : undefined)

  async function selectHost() {
    while (true) {
      if (input === undefined) {
        if (keepHost) {
          input = (await ask('  Address: ')) || keepHost
        } else {
          print(`Step 1 of 2: Web address

  Type the address people will use, for example  zentra.company.com
  ${previous ? `Press Enter to keep ${previous.address}` : `No domain yet? Press Enter to use this server's IP address: ${ip}`}
  You can add a domain later.`)
          if (!isPublicIp(ip)) print('  On a cloud server, type its public address instead.')
          input = (await ask('  Address: ')) || (previous?.address ?? ip)
        }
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
        if (keepHost === host || addresses.includes(host) || automatic || previous?.address === host ||
          yes(await ask(`This server doesn't have the address ${host}. On a cloud server that can be right. Use it anyway? [y/N] `))) return parsed
        input = undefined
        continue
      }
      return parsed
    }
  }

  async function lookupHost(host) {
    try { return await lookup(host) } catch { return [] }
  }

  async function checkAutoDns(host) {
    while (true) {
      const records = await lookupHost(host)
      if (records.length && records.every(record => addresses.includes(record))) return host
      const found = records.length > 0
      if (found && (values['accept-other-address'] ||
        (automatic && previous?.address === host && previous.connection === 'auto'))) return host
      const reason = found
        ? `${host} points to ${records.join(', ')}. This server has the address ${ip}. On a cloud server that can be right.`
        : `Zentra could not find ${host}. Check its DNS settings.`
      if (automatic) stop(found ? reason + ' Check the DNS record, or add --accept-other-address to use it anyway.' : reason)
      print(reason)
      const action = await ask('1) Check again  2) Other address  3) Use the IP address for now' +
        (found ? '  4) Use this domain anyway' : '') + ': ')
      if (action === '4' && found) return host
      if (action === '2') return 'other'
      if (action === '3') return ip
    }
  }

  async function askCompanyCert(host) {
    let certPath = values.cert
    let keyPath = values.key
    const canReuse = previous?.address === host && previous?.connection === 'files' && Boolean(previous?.hasSavedCerts)
    if (automatic && certPath === undefined && keyPath === undefined && canReuse) {
      return null
    }
    if (automatic && (certPath === undefined || keyPath === undefined)) {
      const missing = []
      if (certPath === undefined) missing.push('--cert')
      if (keyPath === undefined) missing.push('--key')
      stop(`Add ${missing.join(' and ')} to use a company certificate with --yes.`)
    }
    while (true) {
      if (certPath === undefined) certPath = await ask('  Certificate file: ')
      if (keyPath === undefined) keyPath = await ask('  Key file: ')
      try {
        return validateCertificate({ certPath, keyPath, host })
      } catch (error) {
        if (automatic || (values.cert !== undefined && values.key !== undefined)) stop(error.message)
        print(error.message)
        certPath = undefined
        keyPath = undefined
      }
    }
  }

  async function askProxy(host) {
    const defaultProxy = previous?.address === host && previous?.connection === 'proxy' && previous?.trustedProxy
      ? previous.trustedProxy
      : '127.0.0.1'
    let raw = values['proxy-ip']
    while (true) {
      if (raw === undefined) {
        raw = automatic
          ? defaultProxy
          : ((await ask(`  IP address of your proxy [${defaultProxy}]: `)) || defaultProxy)
      }
      try {
        const trustedProxy = parseTrustedProxy(raw)
        print(proxyInstructions({ address: host, trustedProxy }))
        return trustedProxy
      } catch (error) {
        if (automatic || values['proxy-ip'] !== undefined) stop(error.message)
        print(error.message)
        raw = undefined
      }
    }
  }

  async function askWebhooks(host, mode) {
    if (values.webhooks !== undefined) return Boolean(values.webhooks)
    if (automatic) {
      return previous?.address === host && previous?.connection === mode && typeof previous?.webhooks === 'boolean'
        ? previous.webhooks
        : false
    }
    return yes(await ask(`  Can the internet reach this address? GitHub can then send changes at once.
  If not, Zentra checks for changes every hour. [y/N] `))
  }

  while (true) {
    const { host: address, isIp } = await selectHost()
    const requested = values.https
    if (requested !== undefined && !(isIp ? ['own', 'off'] : ['auto', 'files', 'own', 'proxy']).includes(requested)) {
      stop(isIp
        ? 'Use --https own or --https off for an IP address.'
        : 'Use --https auto, files, own or proxy for a domain.')
    }

    if (!isIp) {
      const map = { auto: '1', files: '2', own: '3', proxy: '4' }
      let choice = requested ? map[requested] : automatic ? (previous?.address === address ? map[previous.connection] ?? '1' : '1') : undefined
      if (!choice) {
        print(`Step 2 of 2: Secure connection (HTTPS) for ${address}

  1) Automatic (recommended)
     Free certificate, renewed by itself. The internet must be able to
     reach this server on ports 80 and 443.

  2) Our own company certificate
     You have a certificate file and a key file.

  3) Zentra's own certificate
     For an internal network. Browsers show a warning until your devices
     trust it.

  4) Behind our own proxy
     nginx, Traefik or a load balancer already handles HTTPS.`)
        choice = (await ask('  Choose 1, 2, 3 or 4 [1]: ')) || '1'
      }

      if (choice === '1') {
        const result = await checkAutoDns(address)
        if (result === 'other') {
          input = undefined
          continue
        }
        if (result === ip) {
          input = ip
          continue
        }
        return { address, connection: 'auto' }
      }
      if (choice === '2') {
        const cert = await askCompanyCert(address)
        const webhooks = await askWebhooks(address, 'files')
        return {
          address,
          connection: 'files',
          webhooks,
          ...(cert ? { certPem: cert.certPem, keyPem: cert.keyPem } : {}),
        }
      }
      if (choice === '3') {
        const records = await lookupHost(address)
        if (!records.length || !records.every(record => addresses.includes(record))) {
          print(`  Note: ${address} doesn't point to this server yet. Add it to your company's DNS.`)
        }
        return { address, connection: 'own' }
      }
      if (choice === '4') {
        const trustedProxy = await askProxy(address)
        const webhooks = await askWebhooks(address, 'proxy')
        return { address, connection: 'proxy', trustedProxy, webhooks }
      }
      if (automatic) stop('Choose 1, 2, 3 or 4.')
      print('Choose 1, 2, 3 or 4.')
      input = address
      continue
    }

    let connection = 'own'
    const keptHttp = previous?.connection === 'http' && previous.address === address
    if (isPublicIp(address)) {
      const notice = `${address} is a public internet address, so Zentra uses encryption here.`
      if (requested === 'off') stop(notice)
      print(notice)
    } else {
      let choice = requested ? (requested === 'off' ? '2' : '1') : automatic ? (keptHttp ? '2' : '1') : undefined
      while (true) {
        if (!choice) {
          print(`Step 2 of 2: Connection

  1) Encrypted (recommended)
     Zentra makes its own certificate. Browsers show a warning the first
     time, because they don't know it.

  2) Not encrypted
     For testing, or a network you fully trust. Others on the network can
     read passwords and everything else.`)
          const usual = previous?.connection === 'http' ? '2' : '1'
          choice = (await ask(`  Choose 1 or 2 [${usual}]: `)) || usual
        }
        if (choice === '1') break
        if (choice === '2') {
          print(`  Without encryption:
   - Passwords and the setup code can be read by others on the network.
   - API keys are refused.
   - Copy buttons don't work. You can still select text and copy it.
   - GitHub can't send changes. Zentra checks for them every hour.
   - Email can't be connected.`)
          const accepted = values['accept-no-encryption'] || (automatic && keptHttp)
          if (automatic && !accepted) stop('Add --accept-no-encryption to use HTTP.')
          if (accepted || await ask('  Type  yes  to continue without encryption, or press Enter to go back: ') === 'yes') {
            connection = 'http'
            break
          }
        }
        choice = undefined
      }
    }
    return { address, connection }
  }
}

// previous: the answers of an install that did not finish. They are the defaults.
export async function questions({ args, ip, addresses, ask, print, lookup = resolve4, previous }) {
  const string = { type: 'string' }
  const boolean = { type: 'boolean' }
  const { values } = parseArgs({ args, options: {
    address: string,
    https: string,
    cert: string,
    key: string,
    'proxy-ip': string,
    webhooks: boolean,
    yes: boolean,
    'accept-no-encryption': boolean,
    'accept-other-address': boolean,
  } })
  const automatic = Boolean(values.yes)
  const choice = await askConnection({ values, ip, addresses, ask, print, lookup, previous })
  if (!choice) return null
  const settings = buildSettings({
    address: choice.address,
    connection: choice.connection,
    trustedProxy: choice.trustedProxy,
    webhooks: choice.webhooks,
  })
  print(`Ready to install

  Address      ${settings.SITE_URL}
  Connection   ${connectionLabel(choice.connection)}
  Data         /var/lib/docker/volumes (kept when you update)`)
  if (!automatic && !yes((await ask('  Start? [Y/n] ')) || 'y')) return null
  return choice
}
