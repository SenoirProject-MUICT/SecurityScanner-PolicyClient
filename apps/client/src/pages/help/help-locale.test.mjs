import assert from 'node:assert/strict'
import test from 'node:test'
import { helpLocale, helpSectionHref } from './help-locale.ts'
import { localizeTopics } from '../../../../../scripts/help/site.mjs'

const load = async () => ({ default: { title: '', file: '', tree: { type: 'root' }, assets: [] } })
const page = (route, title) => ({ route, title, menu: title, intro: '', load })
const topic = (slug, name, pages) => ({ slug, name, pages })

test('help pages are Thai only when the app language is Thai, and English otherwise', () => {
  assert.equal(helpLocale('th'), 'th')
  assert.equal(helpLocale('th-TH'), 'th')
  assert.equal(helpLocale('en'), 'en')
  assert.equal(helpLocale('en-GB'), 'en')
  assert.equal(helpLocale('fr'), 'en')
  assert.equal(helpLocale(undefined), 'en')
  assert.equal(helpLocale(null), 'en')
})

test('Thai pages replace English ones, and missing pages or topics fall back to English', () => {
  const englishApi = page('/help/api', 'All policies')
  const englishList = page('/help/api/list', 'A page at a time')
  const englishChannels = page('/help/channels', 'Connect channels')
  const thaiApi = page('/help/api', 'ดึงนโยบายทั้งหมด')
  const english = [
    topic('api', 'API', [englishApi, englishList]),
    topic('channels', 'Channels', [englishChannels]),
  ]
  const thai = [
    topic('api', 'API ไทย', [thaiApi]),
    topic('extra', 'Extra', [page('/help/extra', 'Extra')]),
  ]

  const merged = localizeTopics(english, thai)

  assert.deepEqual(merged.map(({ slug, name }) => [slug, name]), [['api', 'API ไทย'], ['channels', 'Channels']])
  assert.deepEqual(merged[0].pages.map(({ route, title }) => [route, title]), [
    ['/help/api', 'ดึงนโยบายทั้งหมด'],
    ['/help/api/list', 'A page at a time'],
  ])
  assert.equal(merged[0].pages[0], thaiApi)
  assert.equal(merged[0].pages[1], englishList, 'a page with no Thai file keeps its English page')
  assert.equal(merged[1].pages[0], englishChannels, 'a topic with no Thai folder keeps its English name and pages')
  assert.equal(english[0].name, 'API', 'English topics are not changed')
})

test('app links to help sections use the heading address of the active language', () => {
  assert.equal(helpSectionHref('/help/api', 'get-a-key', 'en'), '/help/api#get-a-key')
  assert.equal(helpSectionHref('/help/api', 'get-a-key', 'th'), '/help/api#สร้าง-api-key')
  assert.equal(helpSectionHref('/help/api/list', 'what-comes-back', 'th-TH'), '/help/api/list#สิ่งที่ได้กลับมา')
  assert.equal(helpSectionHref('/help/api', 'what-comes-back', 'en'), '/help/api#what-comes-back')
  assert.equal(helpSectionHref('/help/api/list', 'what-comes-back', 'fr'), '/help/api/list#what-comes-back')
})
