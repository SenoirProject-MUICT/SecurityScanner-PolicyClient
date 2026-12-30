// Where Zentra keeps its files. A Linux server uses the system folders. The macOS and Windows
// installs set ZENTRA_HOME (the user folder, mounted at the same path in the tools container so
// Docker sees the same path) and ZENTRA_PLATFORM. ZENTRA_PROJECT names the Compose project.
import path from 'node:path'

export function makeLayout(env = process.env) {
  const project = env.ZENTRA_PROJECT ?? 'zentra'
  if (!/^[a-z][a-z0-9]{0,23}$/.test(project)) throw new Error('ZENTRA_PROJECT must be 1 to 24 lowercase letters or digits.')
  const home = env.ZENTRA_HOME
  if (home === undefined) {
    if (project !== 'zentra' || env.ZENTRA_PLATFORM !== undefined) throw new Error('Custom projects require a desktop layout.')
    return Object.freeze({
      local: false, platform: 'linux', project, home,
      etc: '/etc/zentra', certs: '/etc/zentra/certs', update: '/var/lib/zentra/update',
      backups: '/var/lib/zentra/backups', lock: '/var/lib/zentra/server.lock',
      releases: '/opt/zentra/releases', command: '/host-bin/zentra', stateRoot: '/var/lib/zentra',
    })
  }
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(home) || path.resolve(home) !== home || home === '/') {
    throw new Error('ZENTRA_HOME must be a folder path without spaces or special characters.')
  }
  if (env.ZENTRA_PLATFORM !== 'darwin' && env.ZENTRA_PLATFORM !== 'windows') {
    throw new Error('ZENTRA_PLATFORM must be darwin or windows when ZENTRA_HOME is set.')
  }
  const state = path.join(home, 'state')
  return Object.freeze({
    local: true, platform: env.ZENTRA_PLATFORM, project, home,
    etc: path.join(home, 'etc'), certs: path.join(home, 'etc', 'certs'), update: path.join(state, 'update'),
    backups: path.join(state, 'backups'), lock: path.join(state, 'server.lock'),
    releases: path.join(home, 'releases'),
    command: env.ZENTRA_PLATFORM === 'windows' ? '/host-bin/zentra.cmd' : path.join(home, 'bin', 'zentra'),
    stateRoot: state,
  })
}

export const layout = makeLayout()
