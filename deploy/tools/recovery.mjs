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

export function ownsCommand(text) {
  return text.startsWith('#!/bin/sh\n# Zentra server command\n')
}
