// Colours code while the app is built, so the browser carries no highlighter.
import { createCssVariablesTheme, createHighlighter } from 'shiki'

/** The names a code block may use, what its header says, and the grammar that colours it. */
export const LANGUAGES = {
  sh: { label: 'Shell', grammar: 'shellscript' },
  bash: { label: 'Shell', grammar: 'shellscript' },
  json: { label: 'JSON', grammar: 'json' },
  jsonc: { label: 'JSON', grammar: 'jsonc' },
  yaml: { label: 'YAML', grammar: 'yaml' },
  yml: { label: 'YAML', grammar: 'yaml' },
  python: { label: 'Python', grammar: 'python' },
  js: { label: 'JavaScript', grammar: 'javascript' },
  ts: { label: 'TypeScript', grammar: 'typescript' },
  http: { label: 'HTTP', grammar: 'http' },
  text: { label: 'Text', grammar: null },
}

// Shiki names each colour after what the word is. Ours are the app's text colours, set in the stylesheet.
const KINDS = { comment: 'c', string: 's', 'string-expression': 's', keyword: 'k', constant: 'n' }
const theme = createCssVariablesTheme({ name: 'help', variablePrefix: '--' })
let highlighter

/** One list of { text, kind } per line. */
export async function highlight(code, language) {
  const { grammar } = LANGUAGES[language]
  if (!grammar) return code.split('\n').map((line) => line ? [{ text: line }] : [])
  highlighter ??= createHighlighter({ themes: [theme], langs: [...new Set(Object.values(LANGUAGES).flatMap((item) => item.grammar ?? []))] })
  const { tokens } = (await highlighter).codeToTokens(code, { lang: grammar, theme: 'help' })
  return tokens.map((line) => line.map(({ content, color }) => ({ text: content, kind: KINDS[/--token-([\w-]+)/.exec(color)?.[1]] })))
}
