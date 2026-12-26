/** Display only: the saved name is never changed. Capitalizes an all-lowercase English first word. */
const LOWER_FIRST_WORD = /^[a-z][a-z0-9'’-]*(?=\s|$)/

export function displayWorkspaceName(name: string): string {
  return LOWER_FIRST_WORD.test(name) ? name[0].toUpperCase() + name.slice(1) : name
}

/** "1 member", "3 policies", or that the number could not be had. */
export function countLabel(count: number | null, one: string, many: string) {
  if (count === null) return `${many} unavailable`
  if (count === 0) return many === 'policies' ? 'No policies' : `0 ${many}`
  return `${count} ${count === 1 ? one : many}`
}
