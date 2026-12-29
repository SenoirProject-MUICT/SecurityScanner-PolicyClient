import { fail } from './release.mjs'

export const COMMAND_HELP =
  'sudo zentra status | start | stop | logs [service] | setup-code | address | ' +
  'reset-owner | reset-password <email> | convert-pictures [options] | ' +
  'mail-relay [status|set ...] | help | uninstall [--delete-data]'

const SERVER_COMMANDS = new Set(['reset-owner', 'reset-password', 'convert-pictures', 'mail-relay'])
const EMAIL_PATTERN = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/
const CONTROL_CHAR = /[\x00-\x1f\x7f]/
const MAIL_RELAY_VALUE_FLAGS = new Set([
  '--provider', '--label', '--from-email', '--from-name', '--region',
  '--host', '--port', '--tls', '--username', '--service-id', '--revision',
])
const CONVERT_MODES = new Set(['--dry-run', '--convert', '--delete-originals'])

const helpError = () => fail('command', 'Run sudo zentra help.')

function cleanText(value, message) {
  if (typeof value !== 'string' || !value || CONTROL_CHAR.test(value)) fail('command', message)
  return value
}

export function isServerCommand(action) {
  return SERVER_COMMANDS.has(action)
}

export function validateCommandArgs(action, args = []) {
  if (!Array.isArray(args)) helpError()

  if (action === 'reset-owner') {
    if (args.length === 0) return []
    if (args.length === 1 && args[0] === '--password-stdin') return ['--password-stdin']
    helpError()
  }

  if (action === 'reset-password') {
    if (args.length === 0) fail('command', 'Enter a valid email address.')
    const email = args[0].trim()
    if (!email || email.startsWith('-') || email.length > 254 || !EMAIL_PATTERN.test(email) || CONTROL_CHAR.test(email)) {
      fail('command', 'Enter a valid email address.')
    }
    if (args.length === 1) return [email]
    if (args.length === 3 && args[1] === '--note') {
      const note = cleanText(args[2], 'Run sudo zentra help.')
      if (note.length > 280) fail('command', 'The note must be 280 characters or fewer.')
      return [email, '--note', note]
    }
    helpError()
  }

  if (action === 'convert-pictures') {
    let mode = null
    let confirmCount = null
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]
      if (CONVERT_MODES.has(arg)) {
        if (mode !== null) helpError()
        mode = arg
      } else if (arg === '--confirm-count') {
        const value = args[++i]
        if (typeof value !== 'string' || !/^\d+$/.test(value) || confirmCount !== null) {
          fail('command', 'Use a non-negative whole number for --confirm-count.')
        }
        confirmCount = value
      } else {
        helpError()
      }
    }
    if (confirmCount !== null && mode !== '--delete-originals') {
      fail('command', '--confirm-count only goes with --delete-originals.')
    }
    const out = mode ? [mode] : []
    if (confirmCount !== null) out.push('--confirm-count', confirmCount)
    return out
  }

  if (action === 'mail-relay') {
    if (args.length === 0) return []
    if (args.length === 1 && args[0] === 'status') return ['status']
    if (args[0] !== 'set') helpError()
    const seen = new Set()
    const out = ['set']
    for (let i = 1; i < args.length; i++) {
      const flag = args[i]
      if (flag === '--secret-stdin') {
        if (seen.has(flag)) helpError()
        seen.add(flag)
        out.push(flag)
      } else if (MAIL_RELAY_VALUE_FLAGS.has(flag)) {
        if (seen.has(flag) || i + 1 >= args.length) helpError()
        const value = cleanText(args[++i], 'Run sudo zentra help.')
        seen.add(flag)
        out.push(flag, value)
      } else {
        helpError()
      }
    }
    return out
  }

  helpError()
}

export async function runServerCommand({ action, args = [], compose, print = console.log }) {
  const cliArgs = validateCommandArgs(action, args)

  if (action === 'reset-owner') {
    const interactive = !cliArgs.includes('--password-stdin')
    compose('resetOwnerPassword', undefined, { cliArgs, interactive })
    try {
      compose('endOwnerLinks')
    } catch {
      fail('command', 'The Platform owner password was updated, but ending sessions and open links failed. Check the database and try again.')
    }
    print('The Platform owner password was updated. All sessions and open links were ended.')
    return
  }

  if (action === 'reset-password') {
    compose('resetPassword', undefined, { cliArgs, interactive: false })
    return
  }

  if (action === 'convert-pictures') {
    const interactive = cliArgs.includes('--delete-originals') && !cliArgs.includes('--confirm-count')
    compose('convertPictures', undefined, { cliArgs, interactive })
    return
  }

  if (action === 'mail-relay') {
    const interactive = cliArgs[0] === 'set' && !cliArgs.includes('--secret-stdin')
    compose('mailRelay', undefined, { cliArgs, interactive })
  }
}
