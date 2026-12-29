import type { ResourceKey } from 'i18next'
import type { Namespace } from './config.ts'

/**
 * Thai namespace files are dynamic imports, so Vite emits each as its own chunk and an English
 * page never downloads them. Add a case here when a new namespace is added to `config.ts`.
 */
export async function loadThaiNamespace(namespace: Namespace): Promise<ResourceKey> {
  switch (namespace) {
    case 'common':
      return (await import('./locales/th/common.json', { with: { type: 'json' } })).default
    case 'policies':
      return (await import('./locales/th/policies.json', { with: { type: 'json' } })).default
    case 'reviews':
      return (await import('./locales/th/reviews.json', { with: { type: 'json' } })).default
    case 'settings':
      return (await import('./locales/th/settings.json', { with: { type: 'json' } })).default
    case 'errors':
      return (await import('./locales/th/errors.json', { with: { type: 'json' } })).default
  }
}
