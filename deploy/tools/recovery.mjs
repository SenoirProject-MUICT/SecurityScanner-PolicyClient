import { prepareDirectory, writeAtomic } from './state.mjs'
import { fail } from './release.mjs'

export function recovery(state, version, data, keys) {
  if ((data || state?.installed || state?.installing) && !keys) {
    fail('install', 'There is Zentra data here, but its keys are missing. Restore them before continuing.')
  }
  if ([state?.installed, state?.installing].some(value => value && value !== version)) {
    fail('install', 'Use the installed version of Zentra. A different version needs an update.')
  }
  if (state?.installed) return 'repair'
  if (state?.installing) return 'resume'
  if (data) fail('install', 'Zentra data already exists. Restore the installation settings first.')
  return 'new'
}

export function changesAddress(args) {
  return args.some(arg => /^--(address|https|cert|key|proxy-ip|webhooks|accept-no-encryption|accept-other-address)(=|$)/.test(arg))
}

export function failureText(error, mode) {
  if (error.code !== 'compose-failed' || mode !== 'install') return error.message
  return error.message + '\nThen run the same command again. What is already done is kept.'
}

export function ownsCommand(text) {
  return text.startsWith('#!/bin/sh\n# Zentra server command\n')
    || /^@echo off\r?\nrem Zentra server command\r?\n/.test(text)
}

export function writeCommand(file, text) {
  const batch = file.endsWith('.cmd')
  writeAtomic(file, batch ? text.replace(/\r?\n/g, '\r\n') : text, { mode: 0o755, syncDirectory: !batch })
}

// These files are mounted individually. Postgres opens them after dropping root.
// Their parent stays private on the host, as do all settings and keys.
export function writeAsset(dir, name, data) {
  const mount = ['database/roles.sql', 'database/pg_hba.conf', 'router/Caddyfile'].includes(name)
  if (mount) prepareDirectory(dir + '/' + name.split('/')[0], 0o700)
  writeAtomic(dir + '/' + name, data, { mode: mount ? 0o644 : 0o600 })
}
