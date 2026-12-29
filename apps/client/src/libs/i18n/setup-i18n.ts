import type { BackendModule, ResourceLanguage, ThirdPartyModule, i18n as I18next } from 'i18next'
import {
  DEFAULT_LANGUAGE,
  DEFAULT_NAMESPACE,
  NAMESPACES,
  SUPPORTED_LANGUAGES,
  isNamespace,
  normalizeLanguage,
  syncDocumentLanguage,
  type Language,
  type LanguageDocument,
  type Namespace,
} from './config.ts'

export type SetupI18nOptions = {
  /** English translations bundled with the app. Thai is deliberately not part of this object. */
  english: Record<Namespace, ResourceLanguage>
  /** Fetches one Thai namespace JSON. Only called when Thai is requested. */
  loadThai: (namespace: Namespace) => Promise<unknown>
  document?: LanguageDocument
  /** Registered before init, for example `initReactI18next`. */
  plugin?: ThirdPartyModule
  /** Language to switch to after the English defaults are ready. */
  language?: string
}

export type I18nController = {
  instance: I18next
  /** Resolves with the language that is actually active. */
  ready: Promise<Language>
  setLanguage: (language: string) => Promise<Language>
  getLanguage: () => Language
}

export function setupI18n(instance: I18next, options: SetupI18nOptions): I18nController {
  if (options.plugin) instance.use(options.plugin)

  const doc = options.document ?? (typeof document === 'undefined' ? undefined : document)

  // A backend asks for Thai namespaces only when the language becomes Thai. English resources are
  // already bundled, so the connector skips them and no Thai file is ever requested for English.
  const backend: BackendModule = {
    type: 'backend',
    callbackApi: false,
    init() {},
    read(language, namespace) {
      if (normalizeLanguage(language) !== 'th' || !isNamespace(namespace)) return {}
      return options.loadThai(namespace)
    },
  }
  instance.use(backend)

  instance.on('languageChanged', (language) => { syncDocumentLanguage(language, doc) })

  void instance.init({
    lng: DEFAULT_LANGUAGE,
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: [...SUPPORTED_LANGUAGES],
    defaultNS: DEFAULT_NAMESPACE,
    ns: [...NAMESPACES],
    resources: { en: options.english },
    partialBundledLanguages: true,
    initAsync: false,
    interpolation: { escapeValue: false },
    returnNull: false,
  })
  syncDocumentLanguage(DEFAULT_LANGUAGE, doc)

  const setLanguage = async (language: string): Promise<Language> => {
    await instance.changeLanguage(normalizeLanguage(language))
    const active = syncDocumentLanguage(instance.language, doc)
    return active
  }

  const requested = normalizeLanguage(options.language)
  const ready = requested === DEFAULT_LANGUAGE ? Promise.resolve(DEFAULT_LANGUAGE) : setLanguage(requested)

  return {
    instance,
    ready,
    setLanguage,
    getLanguage: () => normalizeLanguage(instance.language),
  }
}
