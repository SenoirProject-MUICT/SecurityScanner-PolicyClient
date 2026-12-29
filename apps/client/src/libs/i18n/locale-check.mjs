// Compares the English and Thai locale JSON files. Run with `pnpm i18n:check` or through unit tests.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_LOCALES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'locales')
const LOCALE_DIRS = ['en', 'th']
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_.-]+)(?:\s*,[^{}]*)?\s*\}\}/g

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collectLeaves(value, prefix, file, locale, errors, leaves) {
  if (!isPlainObject(value)) {
    errors.push(`${locale}/${file}: must be a JSON object`)
    return
  }
  for (const [key, child] of Object.entries(value)) {
    const keyPath = prefix ? `${prefix}.${key}` : key
    if (isPlainObject(child)) collectLeaves(child, keyPath, file, locale, errors, leaves)
    else leaves.set(keyPath, child)
  }
}

function placeholders(text) {
  const found = new Set()
  for (const match of text.matchAll(PLACEHOLDER)) found.add(match[1])
  return found
}

function samePlaceholders(enText, thText) {
  const en = placeholders(enText)
  const th = placeholders(thText)
  return en.size === th.size && [...en].every((name) => th.has(name))
}

function checkValues(locale, namespace, leaves, errors) {
  const file = `${locale}/${namespace}.json`
  for (const key of [...leaves.keys()].sort()) {
    const value = leaves.get(key)
    if (typeof value !== 'string') errors.push(`${file}: "${key}" must be a string`)
    else if (value.trim() === '') errors.push(`${file}: "${key}" is empty`)
  }
}

function checkPlaceholders(namespace, key, enText, thText, errors) {
  const en = placeholders(enText)
  const th = placeholders(thText)
  const missing = [...en].filter((name) => !th.has(name)).sort()
  const extra = [...th].filter((name) => !en.has(name)).sort()
  if (missing.length === 0 && extra.length === 0) return
  const parts = []
  if (missing.length > 0) parts.push(`missing ${missing.map((name) => `{{${name}}}`).join(', ')}`)
  if (extra.length > 0) parts.push(`extra ${extra.map((name) => `{{${name}}}`).join(', ')}`)
  errors.push(`th/${namespace}.json: "${key}" placeholders differ from en (${parts.join('; ')})`)
}

/** @returns {{ ok: boolean, errors: string[], namespaces: string[], keyCount: number, translated: number, coverage: number }} */
export function checkLocales(localesDir = DEFAULT_LOCALES_DIR) {
  const errors = []
  const namespaces = new Set()
  const present = { en: new Set(), th: new Set() }
  const parsed = { en: new Map(), th: new Map() }

  for (const locale of LOCALE_DIRS) {
    const dir = path.join(localesDir, locale)
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      errors.push(`${locale}: directory is missing`)
      continue
    }
    for (const entry of fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort()) {
      const namespace = entry.slice(0, -'.json'.length)
      namespaces.add(namespace)
      present[locale].add(namespace)
      const file = `${locale}/${entry}`
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'))
        parsed[locale].set(namespace, data)
      } catch (error) {
        errors.push(`${file}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const sortedNamespaces = [...namespaces].sort()
  const enKeys = new Map()
  const thKeys = new Map()

  for (const namespace of sortedNamespaces) {
    if (!present.en.has(namespace)) {
      errors.push(`en/${namespace}.json: missing file (present in th)`)
      continue
    }
    // Collect the English leaves first: English keys count in coverage even when the Thai file
    // is missing or unparseable, so those keys are reported as untranslated instead of skipped.
    const enData = parsed.en.get(namespace)
    const enLeaves = new Map()
    if (enData !== undefined) {
      collectLeaves(enData, '', `${namespace}.json`, 'en', errors, enLeaves)
      enKeys.set(namespace, enLeaves)
      checkValues('en', namespace, enLeaves, errors)
    }

    if (!present.th.has(namespace)) {
      errors.push(`th/${namespace}.json: missing file (present in en)`)
      continue
    }
    const thData = parsed.th.get(namespace)
    if (enData === undefined || thData === undefined) continue // invalid JSON was already reported

    const thLeaves = new Map()
    collectLeaves(thData, '', `${namespace}.json`, 'th', errors, thLeaves)
    thKeys.set(namespace, thLeaves)
    checkValues('th', namespace, thLeaves, errors)

    for (const key of [...enLeaves.keys()].sort()) {
      if (!thLeaves.has(key)) {
        errors.push(`th/${namespace}.json: missing key "${key}" (present in en)`)
        continue
      }
      const enValue = enLeaves.get(key)
      const thValue = thLeaves.get(key)
      if (typeof enValue === 'string' && typeof thValue === 'string') {
        checkPlaceholders(namespace, key, enValue, thValue, errors)
      }
    }
    for (const key of [...thLeaves.keys()].sort()) {
      if (!enLeaves.has(key)) errors.push(`en/${namespace}.json: missing key "${key}" (present in th)`)
    }
  }

  let keyCount = 0
  let translated = 0
  for (const namespace of sortedNamespaces) {
    const enLeaves = enKeys.get(namespace)
    const thLeaves = thKeys.get(namespace)
    if (!enLeaves) continue
    keyCount += enLeaves.size
    if (!thLeaves) continue
    for (const [key, enValue] of enLeaves) {
      const thValue = thLeaves.get(key)
      if (typeof enValue === 'string' && typeof thValue === 'string' && thValue.trim() !== '' && samePlaceholders(enValue, thValue)) {
        translated += 1
      }
    }
  }

  const coverage = keyCount === 0 ? (errors.length === 0 ? 100 : 0) : Math.round((translated / keyCount) * 100)
  return { ok: errors.length === 0, errors, namespaces: sortedNamespaces, keyCount, translated, coverage }
}
