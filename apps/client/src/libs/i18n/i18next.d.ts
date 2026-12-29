// English locale files are the source of truth for valid keys and variables (`tsc -b` checks them).
import 'i18next'
import type enCommon from './locales/en/common.json'
import type enErrors from './locales/en/errors.json'
import type enPolicies from './locales/en/policies.json'
import type enReviews from './locales/en/reviews.json'
import type enSettings from './locales/en/settings.json'

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    returnNull: false
    resources: {
      common: typeof enCommon
      policies: typeof enPolicies
      reviews: typeof enReviews
      settings: typeof enSettings
      errors: typeof enErrors
    }
  }
}
