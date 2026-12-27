// Projects whose tests read a file that belongs to another project. ci-rules.yml lists those files under
// "watch:"; a change to one of them makes the project affected, as if the project itself had changed.
//
// CLI: changed file paths on stdin, one per line; prints a JSON list of project names.
import { pathToFileURL } from 'node:url'
import { loadRules } from './rules.mjs'

export function watchedProjects(rules, changedFiles) {
  return Object.entries(rules.watch ?? {})
    .filter(([, paths]) => paths.split(',').some((path) =>
      changedFiles.some((file) => path.endsWith('/') ? file.startsWith(path) : file === path)))
    .map(([project]) => project)
    .sort()
}

async function main() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const files = Buffer.concat(chunks).toString('utf8').split('\n').map((line) => line.trim()).filter(Boolean)
  console.log(JSON.stringify(watchedProjects(loadRules(), files)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
