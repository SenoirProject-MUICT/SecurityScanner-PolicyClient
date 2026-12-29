import { apiRequest, ApiRoute, HttpMethod } from '@/libs/api/client'

export type WhatsNewRelease = { version: string; tag: string; name: string; publishedAt: string | null; notes: string; url: string }

export type WhatsNew = {
  currentVersion: string
  enabled: boolean
  releasesUrl: string
  checkError: string | null
  savedAt: string | null
  lastReadVersion: string | null
  /** The newest installed version the person has not read, else null. */
  unread: string | null
  releases: WhatsNewRelease[]
}

export const getWhatsNew = () => apiRequest<WhatsNew>(ApiRoute.me.whatsNew)

export const markWhatsNewRead = (version: string) =>
  apiRequest<{ lastReadVersion: string }>(ApiRoute.me.whatsNew, { method: HttpMethod.Put, data: { version } })

export type ChecksLabel = 'checks' | 'pipeline'
export type LanguagePreference = 'en' | 'th'
export type Preferences = { checksLabel: ChecksLabel; language?: LanguagePreference; effectiveLanguage?: LanguagePreference }

export const getPreferences = () => apiRequest<Preferences>(ApiRoute.me.preferences)

export const putChecksLabel = (checksLabel: ChecksLabel) =>
  apiRequest<Preferences>(ApiRoute.me.preferences, { method: HttpMethod.Put, data: { checksLabel } })

export const putLanguage = (language: LanguagePreference) =>
  apiRequest<Preferences>(ApiRoute.me.preferences, { method: HttpMethod.Put, data: { language } })
