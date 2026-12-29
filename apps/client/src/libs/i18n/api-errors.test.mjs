import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { apiErrorKey, apiErrorMessage, apiErrorMessageFor } from './api-errors.ts'
import { i18n, setLanguage } from './index.ts'

after(async () => { await setLanguage('en') })

test('known backend codes map to stable api error keys', () => {
  assert.equal(apiErrorKey('rate_limited'), 'api.rate_limited')
  assert.equal(apiErrorKey('webhook_url_invalid'), 'api.webhook_url_invalid')
  assert.equal(apiErrorKey('permission_missing'), 'api.permission_missing')
  assert.equal(apiErrorKey('email_unavailable'), 'api.email_unavailable')
  assert.equal(apiErrorKey(undefined), null)
  assert.equal(apiErrorKey('unknown_future_code'), null)
})

test('English keeps the server wording, and falls back to the key text when missing', async () => {
  await setLanguage('en')
  assert.equal(apiErrorMessage({ code: 'rate_limited', message: 'Try again in 5 minutes.' }), 'Try again in 5 minutes.')
  assert.equal(apiErrorMessage({ code: 'rate_limited', message: '' }), 'Try again later.')
  assert.equal(apiErrorMessage({ code: 'email_unavailable', message: 'Email confirmation is off.' }), 'Email confirmation is off.')
})

test('a language override loads that language in a fresh English session without switching the UI', async () => {
  await setLanguage('en')
  assert.equal(i18n.hasResourceBundle('th', 'errors'), false, 'Thai is not loaded yet in this fresh English session')
  assert.equal(apiErrorMessage({ code: 'no_answer', message: 'No answer.' }, { language: 'th' }), 'No answer. Try again in a minute.')

  assert.equal(await apiErrorMessageFor({ code: 'no_answer', message: 'No answer.' }, { language: 'th' }), 'ไม่ได้รับการตอบกลับ ลองใหม่อีกครั้งในอีกหนึ่งนาที')
  assert.equal(i18n.language, 'en', 'loading the override language does not change the active UI language')
  assert.equal(i18n.hasResourceBundle('th', 'errors'), true)
})

test('Thai translates known codes instead of showing the server English', async () => {
  await setLanguage('th')
  assert.equal(apiErrorMessage({ code: 'rate_limited', message: 'Try again later.' }), 'ลองใหม่อีกครั้งภายหลัง')
  assert.equal(apiErrorMessage({ code: 'webhook_url_invalid', message: 'http://bad is not allowed.' }), 'ป้อนที่อยู่ webhook ที่ถูกต้อง')
  assert.equal(apiErrorMessage({ code: 'permission_missing', message: 'Ask the owner to grant permission.' }), 'Zentra ต้องการสิทธิ์เพิ่มเติมจาก GitHub App')
  assert.equal(apiErrorMessage({ code: 'email_unavailable', message: 'Email confirmation is off.' }), 'ส่งอีเมลไม่ได้ในขณะนี้')
  assert.equal(apiErrorMessage({ code: 'registration_closed', message: 'Registration is closed.' }), 'ปิดรับสมัครแล้ว ขอสิทธิ์เข้าถึงจากเจ้าของแพลตฟอร์มของคุณ')
})

test('unknown codes always keep the server message, in both languages', async () => {
  await setLanguage('th')
  assert.equal(apiErrorMessage({ code: 'brand_new_code', message: 'Something new happened.' }), 'Something new happened.')
  await setLanguage('en')
  assert.equal(apiErrorMessage({ code: 'brand_new_code', message: 'Something new happened.' }), 'Something new happened.')
})

test('missing messages fall back to the localized generic error', async () => {
  await setLanguage('en')
  assert.equal(apiErrorMessage({ code: 'brand_new_code', message: '' }), 'Something went wrong. Try again.')
  assert.equal(apiErrorMessage(null), 'Something went wrong. Try again.')
  assert.equal(apiErrorMessage(new Error('')), 'Something went wrong. Try again.')
  await setLanguage('th')
  assert.equal(apiErrorMessage({ message: '' }), 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง')
  assert.equal(apiErrorMessage(new Error('Network down')), 'Network down')
})

test('a language option overrides the active language for known codes', async () => {
  await setLanguage('en')
  assert.equal(apiErrorMessage({ code: 'rate_limited', message: 'Try again later.' }, { language: 'en' }), 'Try again later.')
  assert.equal(await apiErrorMessageFor({ code: 'no_answer', message: 'No answer.' }, { language: 'th' }), 'ไม่ได้รับการตอบกลับ ลองใหม่อีกครั้งในอีกหนึ่งนาที')
})
