#!/usr/bin/env node
// Fast guardrail for locale JSON: `pnpm i18n:check`, or `node check-locales.mjs [localesDir]`.
import console from 'node:console'
import path from 'node:path'
import process from 'node:process'
import { checkLocales } from './locale-check.mjs'

const target = process.argv[2] ? path.resolve(process.argv[2]) : undefined
const result = checkLocales(target)

if (result.ok) {
  console.log(`Locales OK: ${result.namespaces.length} namespaces, ${result.keyCount} keys, Thai coverage ${result.coverage}%`)
} else {
  console.error(`Locale check failed (${result.errors.length} problems):`)
  for (const error of result.errors) console.error(`  - ${error}`)
  console.log(`Thai coverage ${result.coverage}%`)
  process.exitCode = 1
}
