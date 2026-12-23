import { ApiError } from '@/libs/api/client'
import { normalizeGlob } from './folders'
import { failMockRequest, simulateMockLoading } from '@/libs/mock-delay'
import type { GlobMatch, GlobSuggestion, ScannerSetupService, SetupChoices, SetupFile, SetupPreview, SetupPullRequest, SetupRepository, SetupVersion } from './types'

const VERSIONS: SetupVersion[] = [
  { version: '1.4.0', pinned_sha: '4f5514d0c1a9e6b2f3d87a15c0b94e7d2a6f3c81', is_default: true },
  { version: '1.3.2', pinned_sha: '9a01c7e3b5d2f48a60c1e9d7b3a54f2c8e0d1b67', is_default: false },
]
/** The sample repository's files, so a typed folder can be matched without a server. */
const FILES = [
  '.claude/skills/review/SKILL.md', '.claude/skills/triage/SKILL.md', 'skills/deploy/SKILL.md',
  'tools/agent-legacy/SKILL.md', 'tools/agent-legacy/run.sh', 'docs/knowledge/security.md', 'docs/knowledge/pull-requests.md',
  'experiments/agent-x/SKILL.md',
]
const KEY_URL = 'https://typesafe.ai/'
const key = (repositoryId: string) => `policy-desk.scanner-setup.pr.${repositoryId}`

function flagged(name: string) {
  try { return Boolean(window.sessionStorage.getItem(`mock-setup:${name}`)) } catch { return false }
}

function globToRegExp(glob: string) {
  const source = glob.split('**').map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('.*')
  return new RegExp(`^${source}(/.*)?$`)
}
const match = (glob: string): GlobMatch => {
  const pattern = globToRegExp(glob)
  const files = FILES.filter((file) => pattern.test(file))
  return { glob, count: files.length, files }
}

function suggestion(glob: string, isDefault: boolean): GlobSuggestion {
  const found = match(glob)
  return { glob, count: found.count, examples: found.files.slice(0, 2), is_default: isDefault }
}

function readCurrent(repository: SetupRepository): SetupPullRequest | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key(repository.id)) ?? 'null') as SetupPullRequest | null
    if (saved) return saved
  } catch { /* nothing saved */ }
  // A test can ask for a setup pull request somebody else already opened (sessionStorage `mock-setup:existing_pr`).
  return flagged('existing_pr') ? pullRequest(58, '1.3.2', 'Dana Reyes') : null
}

function pullRequest(number: number, version: string, name: string | null): SetupPullRequest {
  return { number, url: `https://github.com/acme-labs/repository/pull/${number}`, branch: 'policydesk/skillscan-setup', state: 'open', version, opened_by_name: name, created_at: new Date().toISOString(), reused: false, key_url: KEY_URL }
}

const quote = (items: string[]) => items.map((item) => `    - "${item}"`)
const jobYml = (choices: SetupChoices) => ['# Written by Policy Desk. Tells the scanner which folders to scan.', 'input:', '  skills:', ...quote(choices.skills), '  knowledge:', ...quote(choices.knowledge)].join('\n')

function workflow(version: SetupVersion) {
  return ['name: skillscan', 'on:', '  pull_request:', '    types: [opened, synchronize, reopened, ready_for_review]', 'permissions:', '  contents: read', 'jobs:', '  skillscan:', '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/checkout@v4', '      - id: skillscan', `        uses: SenoirProject-MUICT/SecurityScanner-Scanner/action@${version.pinned_sha}`, '        env:', '          TYPESAFE_API_KEY: ${{ secrets.TYPESAFE_API_KEY }}', '      - name: Save the scan record'].join('\n')
}

/** A plain line diff, enough to show what an existing file would change. */
function diffOf(before: string, after: string) {
  const old = before.split('\n'), next = after.split('\n')
  return ['--- a/job.yml', '+++ b/job.yml', `@@ -1,${old.length} +1,${next.length} @@`, ...old.filter((line) => !next.includes(line)).map((line) => `-${line}`), ...next.map((line) => `${old.includes(line) ? ' ' : '+'}${line}`)].join('\n')
}

function buildPreview(repository: SetupRepository, choices: SetupChoices): SetupPreview {
  const version = VERSIONS.find((item) => item.version === choices.version) ?? VERSIONS[0]!
  const job = jobYml(choices)
  const exists = repository.name === 'policydesk-web'
  const existingJob = ['input:', '  skills:', '    - "skills/**"', '  knowledge:', '    - "kb/**"'].join('\n')
  const files: SetupFile[] = [
    { path: 'job.yml', action: exists ? 'update' : 'create', content: job, diff: exists ? diffOf(existingJob, job) : null },
    { path: '.github/workflows/skillscan.yml', action: 'create', content: workflow(version), diff: null },
  ]
  const skillMatches = choices.skills.map(normalizeGlob).map(match)
  const covered = skillMatches.flatMap((item) => item.files)
  return {
    version, mode: 'pr', branch_base: 'main', files, skill_matches: skillMatches, knowledge_matches: choices.knowledge.map(normalizeGlob).map(match),
    skills_outside: FILES.filter((file) => file.endsWith('/SKILL.md') && !covered.includes(file)),
    warnings: [
      ...(exists ? ['The existing .github/workflows/skillscan.yml will be replaced as a whole file.'] : []),
      'To block merging until a scan passes, require the Zentra security review check from the GitHub App “Policy Desk 4f2a”: in GitHub open Settings, then Rules or Branches, turn on required status checks, add Zentra security review and pick “Policy Desk 4f2a” as its source. Do not leave the source on “any source”: then any workflow in the repository could fake this check. That name covers the default branch; on another protected branch require Zentra security review (<branch>). GitHub lists a check after it has run once, so do this after merging the setup. Remove decision, scan and skillscan from the required checks. Pull requests from forks, or that change the scanner workflow, fail this check: a repository admin has to merge them with a bypass.',
    ], key_notice: 'The scanner’s Jev intent analysis needs a TypeSafe key, which is a paid service. Policy Desk never handles the key.', key_url: KEY_URL,
  }
}

function problem(status: number, code: string, fix: string, extra: Record<string, unknown> = {}) {
  return new ApiError(fix, status, { code, body: { code, fix, ...extra } })
}

export const mockScannerSetup: ScannerSetupService = {
  async listVersions() {
    await simulateMockLoading('scanner-versions')
    failMockRequest('scanner-versions')
    return VERSIONS
  },
  async getCurrent(_workspaceId, repository) {
    await simulateMockLoading('scanner-setup-current')
    return readCurrent(repository)
  },
  async getSuggestions() {
    await simulateMockLoading('scanner-setup-suggestions')
    if (flagged('suggestions_fail')) throw new Error('The server is not responding. Try again in a moment.')
    const unavailable = flagged('unavailable')
    return {
      default_branch: 'main', tree_truncated: false,
      // A repository with a knowledge folder and no skill folder (sessionStorage `mock-setup:no_skills`).
      skills: flagged('no_skills') ? [] : [suggestion('.claude/skills/**', true), suggestion('skills/**', true), suggestion('tools/agent-*', false)],
      knowledge: [suggestion('docs/knowledge/**', true)],
      action_available: !unavailable,
      unavailable_reason: unavailable ? 'The scanner is private for now, so setup pull requests only work for repositories in SenoirProject-MUICT. It opens to other organizations when the scanner is published.' : null,
    }
  },
  async preview(_workspaceId, repository, choices) {
    await simulateMockLoading('scanner-setup-preview')
    failMockRequest('scanner-setup-preview')
    // A real request cannot leave an offline browser.
    if (!navigator.onLine) throw new Error('Could not reach the server. Check your connection and try again.')
    // The server refuses an empty list, so the mock does too.
    if (!choices.skills.length || !choices.knowledge.length) throw problem(422, 'validation_error', 'Add at least one folder of each kind.')
    if (flagged('preview_workflow_name_taken')) throw problem(409, 'workflow_name_taken', 'Both skillscan.yml and policydesk-skillscan.yml already exist and neither uses the scanner. Rename one of them and try again.')
    if (flagged('preview_permission_missing')) throw problem(409, 'permission_missing', 'A GitHub owner of this account needs to approve the new permission for the Policy Desk app. Until then, copy the files into the repository yourself.', { missing: ['workflows'], grant: ['Workflows: Read and write'] })
    if (flagged('preview_workflow_search_limited')) throw problem(409, 'workflow_search_limited', 'This repository has more than 20 workflow files, so Policy Desk cannot confirm that none of them already runs the scanner. Add the scanner files yourself, or remove workflows you no longer use and try again.')
    return buildPreview(repository, choices)
  },
  async open(_workspaceId, repository, choices) {
    await simulateMockLoading('scanner-setup-open')
    const existing = readCurrent(repository)
    if (existing) return { ...existing, reused: true }
    if (flagged('reused')) return { ...pullRequest(58, '1.3.2', 'Dana Reyes'), reused: true }
    if (flagged('permission_missing')) throw problem(409, 'permission_missing', 'A GitHub owner of this account needs to approve the new permission for the Policy Desk app. Until then, copy the files into the repository yourself.', { missing: ['workflows'], grant: ['Workflows: Read and write'] })
    if (flagged('workflow_search_limited')) throw problem(409, 'workflow_search_limited', 'This repository has more than 20 workflow files, so Policy Desk cannot confirm that none of them already runs the scanner. Add the scanner files yourself, or remove workflows you no longer use and try again.')
    if (flagged('rate_limited')) throw new ApiError('GitHub is limiting requests right now.', 429, { retryAfterSeconds: 30 })
    const opened = pullRequest(61, buildPreview(repository, choices).version.version, 'You')
    window.localStorage.setItem(key(repository.id), JSON.stringify(opened))
    return opened
  },
}
