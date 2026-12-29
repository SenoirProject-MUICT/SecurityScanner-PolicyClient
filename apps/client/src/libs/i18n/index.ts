import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import enCommon from './locales/en/common.json' with { type: 'json' }
import enPolicies from './locales/en/policies.json' with { type: 'json' }
import enReviews from './locales/en/reviews.json' with { type: 'json' }
import enSettings from './locales/en/settings.json' with { type: 'json' }
import enErrors from './locales/en/errors.json' with { type: 'json' }
import { setupI18n } from './setup-i18n.ts'
import { loadThaiNamespace } from './thai.ts'

const english = {
  common: enCommon,
  policies: enPolicies,
  reviews: enReviews,
  settings: enSettings,
  errors: enErrors,
}

export const { instance: i18n, ready, setLanguage, getLanguage } = setupI18n(i18next, {
  english,
  loadThai: loadThaiNamespace,
  plugin: initReactI18next,
})

export default i18n
