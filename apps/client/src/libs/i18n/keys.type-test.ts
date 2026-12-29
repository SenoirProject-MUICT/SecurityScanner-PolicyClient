// Compile-time checks for translation keys. `tsc -b` fails if the English resources stop typing keys.
import i18n from './index.ts'

void i18n.t('appName')
void i18n.t('actions.save')
void i18n.t('policies:title')

// @ts-expect-error a key that is not in the English resources is rejected
void i18n.t('appNameTypo')

// @ts-expect-error a key missing from another namespace is rejected
void i18n.t('policies:missing')
