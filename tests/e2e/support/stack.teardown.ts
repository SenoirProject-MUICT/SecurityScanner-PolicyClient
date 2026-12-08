import { existsSync, rmSync } from 'node:fs'
import { test as teardown } from '@playwright/test'
import { ownerMarker, runVerifyScript } from './verify-scripts'

teardown('stop the verify stack this run started', async () => {
  teardown.setTimeout(5 * 60_000)
  if (!existsSync(ownerMarker)) return
  runVerifyScript('down.sh')
  rmSync(ownerMarker)
})
