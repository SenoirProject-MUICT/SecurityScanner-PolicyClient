import fs from 'node:fs'
import path from 'node:path'
import { parsePostgresMajor, serializeManifest, sha256Hex } from './backup.mjs'

// Writes a valid synthetic backup folder accepted by verifyBackup() for unit tests.
export function writeBackupFixture({
  backupsDir,
  id,
  version,
  postgres,
  kind = 'pre-update',
  paused = true,
  etcDir,
}) {
  const backupDir = path.join(backupsDir, id)
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  const entries = [
    ['db/PG_VERSION', Buffer.from('17\n')],
    ['db_config/custom.conf', Buffer.from('# custom\n')],
    ['storage/example.txt', Buffer.from('hello')],
  ]
  if (etcDir && fs.existsSync(etcDir)) {
    for (const name of ['settings.env', 'secrets.env']) {
      const file = path.join(etcDir, name)
      if (fs.existsSync(file)) entries.push([`etc/${name}`, fs.readFileSync(file)])
    }
  }
  const files = []
  for (const [rel, data] of entries) {
    const dest = path.join(backupDir, rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 })
    fs.writeFileSync(dest, data, { mode: 0o600 })
    files.push({ path: rel, size: data.length, sha256: sha256Hex(data) })
  }
  const manifest = {
    format: 1,
    id,
    kind,
    createdAt: '2026-12-29T10:00:00.000Z',
    version,
    postgres,
    postgresMajor: parsePostgresMajor(postgres),
    arch: process.arch,
    paused,
    offsite: false,
    changedFiles: [],
    warnings: [],
    verified: { pgVerifyBackup: true, checksums: true },
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
  }
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), serializeManifest(manifest), { mode: 0o600 })
  return backupDir
}
