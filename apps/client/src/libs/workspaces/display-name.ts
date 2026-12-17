/** Display only: the saved name is never changed. Capitalizes an all-lowercase English first word. */
const LOWER_FIRST_WORD = /^[a-z][a-z0-9'’-]*(?=\s|$)/

export function displayWorkspaceName(name: string): string {
  return LOWER_FIRST_WORD.test(name) ? name[0].toUpperCase() + name.slice(1) : name
}
