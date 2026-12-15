export const MAX_PASSWORD_UTF8_BYTES = 72
export const PASSWORD_BYTE_LIMIT_MESSAGE = 'Password must be 72 bytes or fewer in UTF-8 (non-Latin characters and emoji use multiple bytes).'
export const MIN_PASSWORD_LENGTH = 8

const utf8Encoder = new TextEncoder()

export function isPasswordWithinByteLimit(value: string) {
  return utf8Encoder.encode(value).length <= MAX_PASSWORD_UTF8_BYTES
}
