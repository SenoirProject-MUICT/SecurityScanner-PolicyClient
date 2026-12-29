# Translations (i18next)

English is bundled and starts by default. Thai JSON is loaded only when the active language is `th`;
`setup-i18n.ts` keeps `<html lang>` in step with the active language.

## Layout

- `config.ts` — supported languages, namespaces, language normalization and `<html lang>` sync.
- `setup-i18n.ts` — i18next setup and the backend that loads Thai namespaces on demand.
- `thai.ts` — dynamic imports for the Thai namespace files (each becomes its own Vite chunk).
- `locales/en/<namespace>.json` and `locales/th/<namespace>.json` — one pair per area:
  - `common` — shared words, shell and auth
  - `policies` — Overview, Policies, Policy detail, Labels, Policy Assistant
  - `reviews` — Repositories, PR checks, Scanner setup, Security reviews
  - `settings` — Settings overlay, Admin pages, API keys, Training data
  - `errors` — backend error codes and notifications

## Adding keys

- Add the key to `locales/en/<namespace>.json`. `i18next.d.ts` types keys from the English files, so
  `tsc -b` rejects an unknown key.
- Add the same key to `locales/th/<namespace>.json` in the same PR, using `docs/glossary-th.md`.
- Interpolation placeholders (`{{name}}`) must match exactly in both files.
- Run `pnpm i18n:check` (or `pnpm --filter @policydesk/client test:unit`) before pushing.

## Adding a namespace

Add the name to `NAMESPACES` in `config.ts`, import the English JSON in `index.ts`, add a dynamic
import case in `thai.ts`, and create both JSON files. Use `useTranslation('<namespace>')` in components.
