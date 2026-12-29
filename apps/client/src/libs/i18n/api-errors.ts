import i18n from './index.ts'
import { DEFAULT_LANGUAGE, normalizeLanguage } from './config.ts'
import enErrors from './locales/en/errors.json' with { type: 'json' }

/** Every backend error code that has a translation in `errors:api`. Keys are the server codes. */
const KNOWN_CODES = new Set(Object.keys(enErrors.api))

export type ApiErrorMessageOptions = {
  /** Defaults to the active interface language. */
  language?: string
  /** Shown when the error carries no message and no known code. Defaults to `errors:generic`. */
  fallback?: string
}

type ErrorLike = { code?: unknown; message?: unknown }

const tr = (key: string, language: string): string =>
  (i18n.t as unknown as (key: string, options?: Record<string, unknown>) => string)(`errors:${key}`, { lng: language })

/** The `errors:api.<code>` key for a known backend code, or null when we have no translation. */
export function apiErrorKey(code: string | null | undefined): string | null {
  return typeof code === 'string' && KNOWN_CODES.has(code) ? `api.${code}` : null
}

/**
 * A server error's wording in the reader's language. Known `ApiError.code` values use the
 * translated `errors:api` strings; unknown codes and plain errors keep the server message; a
 * missing message falls back to the configured fallback or the generic localized line.
 * English always keeps the server's own wording so existing English UI stays identical.
 */
export function apiErrorMessage(error: unknown, options: ApiErrorMessageOptions = {}): string {
  const language = options.language ?? i18n.language ?? 'en'
  const thai = language.toLowerCase().startsWith('th')

  if (typeof error === 'string') return error.trim() || options.fallback || tr('generic', language)

  const record = error && typeof error === 'object' ? (error as ErrorLike) : null
  const code = typeof record?.code === 'string' ? record.code : undefined
  const message = typeof record?.message === 'string' ? record.message.trim() : ''
  const key = apiErrorKey(code)

  if (key) {
    if (thai) return tr(key, language)
    return message || tr(key, language)
  }
  if (message) return message
  return options.fallback ?? tr('generic', language)
}

/**
 * Loads the namespaces needed to translate in `language` (defaults to the active language).
 * Only English is bundled, so a non-active override language must be awaited before
 * `apiErrorMessage` can use its translations.
 */
export async function ensureApiErrorMessageLanguage(language?: string): Promise<void> {
  const target = normalizeLanguage(language ?? i18n.language)
  if (target === DEFAULT_LANGUAGE || i18n.hasResourceBundle(target, 'errors')) return
  await i18n.loadLanguages(target)
}

/** `apiErrorMessage` for a language override: awaits that language's translations first. */
export async function apiErrorMessageFor(error: unknown, options: ApiErrorMessageOptions = {}): Promise<string> {
  await ensureApiErrorMessageLanguage(options.language)
  return apiErrorMessage(error, options)
}
