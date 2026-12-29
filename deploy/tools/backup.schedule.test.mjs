import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folder } from './fixtures.mjs'
import { SYSTEMD_UNITS, describeSchedule, manageSchedule } from './backup.mjs'

const systemdSourceDir = path.resolve(import.meta.dirname, '../systemd')

test('systemd units define nightly 01:30 backup and monthly isolated restore test', () => {
  assert.deepEqual(
    [...SYSTEMD_UNITS].sort(),
    [
      'zentra-backup-test.service',
      'zentra-backup-test.timer',
      'zentra-backup.service',
      'zentra-backup.timer',
    ],
  )

  const backupService = fs.readFileSync(path.join(systemdSourceDir, 'zentra-backup.service'), 'utf8')
  const backupTimer = fs.readFileSync(path.join(systemdSourceDir, 'zentra-backup.timer'), 'utf8')
  const testService = fs.readFileSync(path.join(systemdSourceDir, 'zentra-backup-test.service'), 'utf8')
  const testTimer = fs.readFileSync(path.join(systemdSourceDir, 'zentra-backup-test.timer'), 'utf8')

  assert.match(backupService, /Type=oneshot/)
  assert.match(backupService, /ExecStart=\/usr\/local\/bin\/zentra backup --kind daily/)
  assert.match(backupTimer, /OnCalendar=\*-\*-\* 01:30:00/)
  assert.match(backupTimer, /Persistent=true/)
  assert.match(backupTimer, /Unit=zentra-backup\.service/)

  assert.match(testService, /Type=oneshot/)
  assert.match(testService, /ExecStart=\/usr\/local\/bin\/zentra restore --test-latest/)
  assert.match(testTimer, /OnCalendar=\*-\*-01 03:30:00/)
  assert.match(testTimer, /Persistent=true/)
  assert.match(testTimer, /Unit=zentra-backup-test\.service/)

  const summary = describeSchedule()
  assert.match(summary, /01:30/)
  assert.match(summary, /month/i)
})

test('manageSchedule enables, checks status, and disables timers without a shell', t => {
  const targetDir = folder(t)
  const calls = []
  const run = (file, args, options) => {
    calls.push({ file, args, options })
    return { status: 0, stdout: 'active\n', stderr: '' }
  }

  const enabled = manageSchedule({ action: 'enable', sourceDir: systemdSourceDir, targetDir, run })
  assert.equal(enabled.ok, true)
  for (const unit of SYSTEMD_UNITS) {
    const installed = path.join(targetDir, unit)
    assert.ok(fs.existsSync(installed), unit)
    assert.equal(fs.statSync(installed).mode & 0o777, 0o644)
  }
  assert.ok(calls.some(c => c.file === 'systemctl' && c.args[0] === 'daemon-reload'))
  assert.ok(calls.some(c => c.file === 'systemctl' && c.args[0] === 'enable' && c.args.includes('zentra-backup.timer')))
  assert.ok(calls.some(c => c.file === 'systemctl' && c.args[0] === 'enable' && c.args.includes('zentra-backup-test.timer')))
  for (const c of calls) assert.equal(c.options?.shell, undefined)

  const status = manageSchedule({ action: 'status', sourceDir: systemdSourceDir, targetDir, run })
  assert.equal(status.ok, true)
  assert.equal(status.enabled, true)

  const disabled = manageSchedule({ action: 'disable', sourceDir: systemdSourceDir, targetDir, run })
  assert.equal(disabled.ok, true)
  assert.ok(calls.some(c => c.file === 'systemctl' && c.args[0] === 'disable' && c.args.includes('zentra-backup.timer')))
  assert.ok(calls.some(c => c.file === 'systemctl' && c.args[0] === 'disable' && c.args.includes('zentra-backup-test.timer')))
})

test('manageSchedule rejects unknown actions and reports missing systemctl cleanly', t => {
  const targetDir = folder(t)
  assert.throws(
    () => manageSchedule({ action: 'destroy', sourceDir: systemdSourceDir, targetDir, run: () => assert.fail('ran') }),
    error => error.code === 'bad-command',
  )

  const res = manageSchedule({
    action: 'enable',
    sourceDir: systemdSourceDir,
    targetDir,
    run: () => ({ status: 127, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }), stdout: '', stderr: '' }),
  })
  assert.equal(res.ok, false)
  assert.match(res.message, /systemd/i)
})

test('install-units writes systemd unit files without calling systemctl', t => {
  const targetDir = folder(t)
  const result = manageSchedule({
    action: 'install-units',
    sourceDir: systemdSourceDir,
    targetDir,
    run: () => assert.fail('install-units must not invoke systemctl inside the container'),
  })
  assert.equal(result.ok, true)
  assert.equal(result.installed, true)
  for (const unit of SYSTEMD_UNITS) {
    assert.equal(fs.statSync(path.join(targetDir, unit)).mode & 0o777, 0o644)
  }
})

test('manageSchedule status checks each timer separately and reports the disabled one', t => {
  const targetDir = folder(t)
  const partialRun = (file, args) => {
    if (args[0] === 'is-enabled' && args[1] === 'zentra-backup.timer') {
      return { status: 1, stdout: 'disabled\n', stderr: '' }
    }
    return { status: 0, stdout: 'enabled\n', stderr: '' }
  }
  const status = manageSchedule({ action: 'status', sourceDir: systemdSourceDir, targetDir, run: partialRun })
  assert.equal(status.ok, true)
  assert.equal(status.enabled, false)
  assert.match(status.message, /nightly backup timer/i)
  assert.doesNotMatch(status.message, /monthly restore test timer/i)
})

test('host wrapper runs systemctl on the host, checks timers separately, cleans up on uninstall, and mounts storage read-only', () => {
  const wrapper = fs.readFileSync(path.resolve(import.meta.dirname, '../zentra'), 'utf8')
  // install-release.mjs replaces "$tools" install.mjs once; keep a single call site.
  assert.equal((wrapper.match(/"\$tools" install\.mjs/g) ?? []).length, 1)
  assert.match(wrapper, /run_tools backup schedule install-units/)
  assert.match(wrapper, /systemctl daemon-reload/)
  assert.match(wrapper, /systemctl enable --now zentra-backup\.timer zentra-backup-test\.timer/)
  assert.match(wrapper, /systemctl disable --now zentra-backup\.timer zentra-backup-test\.timer/)
  assert.match(wrapper, /systemctl is-enabled zentra-backup\.timer >\/dev\/null/)
  assert.match(wrapper, /systemctl is-enabled zentra-backup-test\.timer >\/dev\/null/)
  assert.match(wrapper, /Nightly backup timer is disabled or missing\./)
  assert.match(wrapper, /Monthly restore test timer is disabled or missing\./)
  // Uninstall disables/stops timers and removes unit files ONLY on exit 0.
  assert.match(wrapper, /if \[ "\$\{1:-\}" = uninstall \]; then[\s\S]*if run_tools "\$@"; then[\s\S]*cleanup_backup_schedule[\s\S]*else[\s\S]*exit \$\?/)
  assert.match(wrapper, /docker volume inspect zentra_storage/)
  assert.match(wrapper, /zentra_storage:\/mnt\/zentra-storage:ro/)
})
