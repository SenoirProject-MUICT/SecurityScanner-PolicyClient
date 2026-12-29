import assert from 'node:assert/strict'
import test from 'node:test'
import { quantity } from './quantity.ts'
import { setLanguage } from '../../libs/i18n/index.ts'

test('English quantities stay singular for one and plural otherwise', async () => {
  await setLanguage('en')
  assert.equal(quantity(1, 'scan'), '1 scan')
  assert.equal(quantity(2, 'scan'), '2 scans')
  assert.equal(quantity(1, 'finding'), '1 finding')
  assert.equal(quantity(2, 'finding'), '2 findings')
  assert.equal(quantity(1, 'review'), '1 review')
  assert.equal(quantity(2, 'review'), '2 reviews')
  assert.equal(quantity(1, 'day'), '1 day')
  assert.equal(quantity(2, 'day'), '2 days')
  assert.equal(quantity(1, 'hour'), '1 hour')
  assert.equal(quantity(1, 'minute'), '1 minute')
  assert.equal(quantity(2, 'minute'), '2 minutes')
  assert.equal(quantity(1, 'second'), '1 second')
  assert.equal(quantity(0, 'day'), '0 days')
})

test('Thai quantities use one wording for every count', async () => {
  await setLanguage('th')
  assert.equal(quantity(1, 'scan'), '1 การสแกน')
  assert.equal(quantity(2, 'scan'), '2 การสแกน')
  assert.equal(quantity(1, 'minute'), '1 นาที')
  assert.equal(quantity(5, 'minute'), '5 นาที')
  assert.equal(quantity(1, 'day'), '1 วัน')
  await setLanguage('en')
})
