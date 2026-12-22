/** The same rules the server applies to a folder glob, so a mistake is caught while typing. */
const ALLOWED = /^[A-Za-z0-9._@+~/*?\- ]{1,256}$/
export const MAX_FOLDERS = 16
export const FOLDER_HINT = 'Use a repository-relative folder such as skills/** (letters, digits and . _ - / * ? only; no leading /, no .. and no empty folder names).'

export function folderProblem(glob: string): string | null {
  if (!ALLOWED.test(glob) || glob !== glob.trim() || glob.startsWith('/') || glob.split('/').some((part) => part === '' || part === '..')) return FOLDER_HINT
  const parts = normalizeGlob(glob).split('/')
  if (parts.length > 16 || parts.filter((part) => part === '**').length > 3) return 'Use at most 16 folder levels and 3 ** in one folder.'
  return null
}

/** Blank rows are ignored; the rest must be valid and not repeated. Returns one message per row index. */
export function folderProblems(globs: string[]): Map<number, string> {
  const problems = new Map<number, string>()
  const seen = new Set<string>()
  globs.forEach((glob, index) => {
    if (glob === '') return
    const problem = folderProblem(glob)
    if (problem) problems.set(index, problem)
    else if (seen.has(glob)) problems.set(index, 'This folder is already in the list.')
    seen.add(glob)
  })
  return problems
}

// The server collapses repeated double-star folders into one, and reports matches under that shorter form.
export function normalizeGlob(glob: string): string {
  return glob.split('/').filter((part, index, all) => !(part === '**' && all[index - 1] === '**')).join('/')
}
