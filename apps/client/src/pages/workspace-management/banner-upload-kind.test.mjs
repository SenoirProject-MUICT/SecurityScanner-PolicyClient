import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceBannerKind } from './banner-upload-kind.ts'

test('the banner minimum stays the same object across language changes', () => {
  const english = workspaceBannerKind((key) => key)
  const thai = workspaceBannerKind((key) => `th:${key}`)

  assert.equal(english.minimum.width, 600)
  assert.equal(english.minimum.height, 260)
  assert.equal(
    english.minimum,
    thai.minimum,
    'a new minimum object would rerun the picture read effect and drop the crop when the language changes',
  )
  assert.equal(thai.frames[0].name, 'th:workspace.bannerUpload.wideName')
})
