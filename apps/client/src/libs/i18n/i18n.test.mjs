import assert from 'node:assert/strict'
import test from 'node:test'
import { createInstance } from 'i18next'
import { NAMESPACES, normalizeLanguage, syncDocumentLanguage } from './config.ts'
import { setupI18n } from './setup-i18n.ts'

const EN = {
  common: { appName: 'Zentra', greeting: 'Hello {{name}}', actions: { save: 'Save' } },
  policies: { title: 'Policies' },
  reviews: { title: 'Security reviews' },
  settings: { title: 'Settings' },
  errors: { generic: 'Something went wrong.' },
}

const TH = {
  common: { appName: 'Zentra', greeting: 'สวัสดี {{name}}' },
  policies: { title: 'นโยบาย' },
  reviews: { title: 'การตรวจสอบความปลอดภัย' },
  settings: { title: 'การตั้งค่า' },
  errors: { generic: 'เกิดข้อผิดพลาด' },
}

function fakeDocument(lang = 'en') {
  return { documentElement: { lang } }
}

function makeFixture({ failNamespaces = [] } = {}) {
  const calls = []
  const doc = fakeDocument()
  const instance = createInstance()
  const setup = setupI18n(instance, {
    english: EN,
    document: doc,
    loadThai: async (namespace) => {
      calls.push(namespace)
      if (failNamespaces.includes(namespace)) throw new Error(`cannot load ${namespace}`)
      return TH[namespace]
    },
  })
  return { ...setup, calls, doc, instance }
}

test('English starts synchronously, sets lang, and never asks for Thai files', async () => {
  const { instance, calls, doc, ready } = makeFixture()

  assert.equal(await ready, 'en')
  assert.equal(instance.language, 'en')
  assert.equal(instance.t('appName'), 'Zentra')
  assert.equal(instance.t('greeting', { name: 'Nok' }), 'Hello Nok')
  assert.equal(instance.t('policies:title'), 'Policies')
  assert.equal(doc.documentElement.lang, 'en')
  assert.deepEqual(calls, [])
})

test('switching to Thai loads each namespace once and keeps English fallback', async () => {
  const { instance, calls, doc, setLanguage } = makeFixture()

  assert.equal(await setLanguage('th'), 'th')
  assert.equal(instance.language, 'th')
  assert.equal(doc.documentElement.lang, 'th')
  assert.deepEqual([...calls].sort(), [...NAMESPACES].sort())
  assert.equal(instance.t('policies:title'), 'นโยบาย')
  assert.equal(instance.t('greeting', { name: 'Nok' }), 'สวัสดี Nok')
  assert.equal(instance.t('actions.save'), 'Save', 'a key missing from Thai falls back to English')

  assert.equal(await setLanguage('en'), 'en')
  assert.equal(doc.documentElement.lang, 'en')

  assert.equal(await setLanguage('th'), 'th')
  assert.equal(doc.documentElement.lang, 'th')
  assert.equal(calls.length, NAMESPACES.length, 'loaded Thai JSON is reused, not requested again')
})

test('changing the i18next language directly still syncs the document language', async () => {
  const { instance, doc } = makeFixture()

  await instance.changeLanguage('th')
  assert.equal(doc.documentElement.lang, 'th')
  await instance.changeLanguage('en')
  assert.equal(doc.documentElement.lang, 'en')
})

test('unsupported language codes resolve to English and Thai variants resolve to Thai', async () => {
  const { calls, doc, setLanguage } = makeFixture()

  assert.equal(await setLanguage('fr'), 'en')
  assert.equal(doc.documentElement.lang, 'en')
  assert.deepEqual(calls, [])

  assert.equal(await setLanguage('th-TH'), 'th')
  assert.equal(doc.documentElement.lang, 'th')
  assert.deepEqual([...calls].sort(), [...NAMESPACES].sort())
})

test('a failed Thai namespace keeps its English fallback', async () => {
  const { instance, doc, setLanguage } = makeFixture({ failNamespaces: ['policies'] })

  assert.equal(await setLanguage('th'), 'th')
  assert.equal(instance.t('policies:title'), 'Policies')
  assert.equal(instance.t('settings:title'), 'การตั้งค่า')
  assert.equal(doc.documentElement.lang, 'th')
})

test('language normalization and document sync default to English without a DOM', () => {
  assert.equal(normalizeLanguage('th'), 'th')
  assert.equal(normalizeLanguage('th-TH'), 'th')
  assert.equal(normalizeLanguage('en-GB'), 'en')
  assert.equal(normalizeLanguage('fr'), 'en')
  assert.equal(normalizeLanguage(undefined), 'en')

  const doc = fakeDocument('fr')
  assert.equal(syncDocumentLanguage('th', doc), 'th')
  assert.equal(doc.documentElement.lang, 'th')
  assert.equal(syncDocumentLanguage('fr', doc), 'en')
  assert.equal(doc.documentElement.lang, 'en')
  assert.equal(syncDocumentLanguage('th'), 'th')
})

test('the real app setup bundles only English and lazily loads the Thai JSON files', async () => {
  const module = await import('./index.ts')
  const i18n = module.default

  assert.equal(i18n.language, 'en')
  assert.equal(i18n.t('appName'), 'Zentra')
  assert.deepEqual(Object.keys(i18n.options.resources ?? {}), ['en'])
  assert.equal(i18n.hasResourceBundle('th', 'common'), false)

  assert.equal(await module.setLanguage('th'), 'th')
  assert.equal(i18n.t('appName'), 'Zentra')
  assert.equal(i18n.t('policies:title'), 'นโยบาย')
  assert.equal(i18n.t('settings:title'), 'การตั้งค่า')
  assert.equal(i18n.hasResourceBundle('th', 'common'), true)

  assert.equal(await module.setLanguage('en'), 'en')
})
