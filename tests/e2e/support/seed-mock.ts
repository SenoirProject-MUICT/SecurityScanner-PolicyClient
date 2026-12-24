import type { Page } from '@playwright/test'

/**
 * Named, realistic mock scenarios for screenshots, visual checks, and tests that need a page
 * full of data. Everything is written to the same localStorage keys the mock data layer already
 * uses (see the mock data modules under apps/client/src/libs), so no separate mock layer exists.
 *
 * Kept free of extensionless relative imports: scripts/screenshot.ts loads it directly with
 * Node's type stripping, while Playwright specs can import it too.
 */

export type MockScenario = 'rich' | 'empty' | 'long-text'

export const MOCK_KEYS = {
  auth: 'policy-desk.mock-auth.v1',
  workspaces: 'policy-desk.mock-workspaces.v1',
  policies: 'policy-desk.policies.v2',
  activity: 'policy-desk.activity.v1',
  history: 'policy-desk.approval-history.v1',
  labels: 'policy-desk.labels.v1',
  repositories: 'policy-desk.repositories.v2',
  theme: 'zentra-theme',
} as const

export const MOCK_WORKSPACE_ID = 'mock-workspace-shared'
export const MOCK_USER = {
  id: 'mock-e2e-admin',
  name: 'Alex Morgan',
  email: 'alex.morgan@northwind-security.example',
}

export type MockSeedIds = {
  workspaceId: string
  policyId: string
  repositoryId: string
  requestId: string
}

export type MockSeed = {
  scenario: MockScenario
  workspaceId: string
  ids: MockSeedIds
  /** key -> JSON value, ready for localStorage.setItem. */
  storage: Record<string, string>
}

type Member = {
  id: string
  workspaceId: string
  userId: string | null
  email: string
  name: string
  role: 'owner' | 'security_admin' | 'reviewer'
  status: 'active' | 'invited' | 'disabled'
  isDefault: boolean
  createdAt: string
}

type StoredPolicy = {
  id: string
  workspaceId: string
  name: string
  description: string
  labels: string[]
  status: 'draft' | 'pending' | 'active' | 'inactive' | 'rejected'
  effectiveFrom: string | null
  effectiveUntil: string | null
  ownerId: string
  createdBy: string
  createdByRole?: 'owner' | 'security_admin' | 'reviewer' | null
  createdAt: string
  updatedAt: string
  version: number
  submittedBy: string | null
  submittedAt: string | null
}

type ChangedFile = {
  id: string
  path: string
  previousPath: string | null
  status: 'added' | 'modified' | 'removed' | 'renamed'
  additions: number
  deletions: number
  changes: number
  patch: string | null
}

type ReviewRequestDetail = {
  id: string
  workspaceId: string
  repositoryId: string
  repositoryFullName: string
  provider: 'github'
  number: number
  title: string
  description: string
  url: string
  state: 'open' | 'closed' | 'merged'
  isDraft: boolean
  author: { login: string; avatarUrl: string | null }
  sourceBranch: string
  targetBranch: string
  headSha: string
  baseSha: string
  fileSummary: {
    added: number
    modified: number
    removed: number
    renamed: number
    additions: number
    deletions: number
    total: number
  }
  createdAt: string
  updatedAt: string
  checksState: 'success' | 'failure' | 'pending' | null
  closedAt: string | null
  mergedAt: string | null
  lastSyncedAt: string
  files: ChangedFile[]
}

const longName =
  'Customer data handling, third-party subprocessors, and cross-border transfer safeguards for regulated environments'

const longDescription = [
  'This policy sets out how the team reviews, approves, and retires access to production systems.',
  'It covers who may request access, what evidence they must attach, how long access lasts, and how it is reviewed each quarter.',
  'Where a vendor or subprocessor is involved, the same rules apply and the security team records the assessment before any data is shared.',
  'Exceptions must name an owner, an expiry date, and the compensating control that keeps the risk acceptable.',
  'When a review is missed, access is paused automatically until a second admin confirms that it is still needed.',
].join(' ')

const longLabel = 'Third-party risk and vendor due diligence'

const dayMs = 24 * 60 * 60 * 1000

function daysAgo(days: number) {
  const date = new Date(Date.now() - days * dayMs)
  date.setHours(9, 0, 0, 0)
  return date.toISOString()
}

function dateOffset(days: number) {
  const date = new Date(Date.now() + days * dayMs)
  return date.toISOString().slice(0, 10)
}

function member(
  workspaceId: string,
  id: string,
  userId: string | null,
  name: string,
  email: string,
  role: Member['role'],
  status: Member['status'],
  isDefault = false,
): Member {
  return {
    id,
    workspaceId,
    userId,
    email,
    name,
    role,
    status,
    isDefault,
    createdAt: daysAgo(40),
  }
}

function policy(
  workspaceId: string,
  values: Partial<StoredPolicy> & Pick<StoredPolicy, 'id' | 'name' | 'status'>,
): StoredPolicy {
  return {
    workspaceId,
    description: '',
    labels: [],
    effectiveFrom: null,
    effectiveUntil: null,
    ownerId: MOCK_USER.id,
    createdBy: MOCK_USER.name,
    createdAt: daysAgo(10),
    updatedAt: daysAgo(1),
    version: 1,
    submittedBy: null,
    submittedAt: null,
    ...values,
  }
}

function changedFile(
  id: string,
  path: string,
  status: ChangedFile['status'],
  additions: number,
  deletions: number,
  patch: string | null = null,
): ChangedFile {
  return { id, path, previousPath: null, status, additions, deletions, changes: additions + deletions, patch }
}

function fileSummary(files: ChangedFile[]): ReviewRequestDetail['fileSummary'] {
  const count = (status: ChangedFile['status']) => files.filter((file) => file.status === status).length
  return {
    added: count('added'),
    modified: count('modified'),
    removed: count('removed'),
    renamed: count('renamed'),
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    total: files.length,
  }
}

function sha(seed: number) {
  return (String(seed) + 'f4c1a9d27b6e8').padEnd(40, '0').slice(0, 40)
}

type RequestSeed = {
  repoIndex: number
  repoName: string
  number: number
  title: string
  description: string
  author: string
  sourceBranch: string
  state?: ReviewRequestDetail['state']
  isDraft?: boolean
  updatedHoursAgo: number
  files: ChangedFile[]
}

function reviewRequest(workspaceId: string, connectionId: string, seed: RequestSeed): ReviewRequestDetail {
  const repositoryId = `${connectionId}-repo-${seed.repoIndex + 1}`
  const fullName = `acme-labs/${seed.repoName}`
  const state = seed.state ?? 'open'
  const updatedAt = new Date(Date.now() - seed.updatedHoursAgo * 3_600_000).toISOString()
  const createdAt = new Date(Date.now() - (seed.updatedHoursAgo + 30) * 3_600_000).toISOString()
  return {
    id: `${repositoryId}-pr-${seed.number}`,
    workspaceId,
    repositoryId,
    repositoryFullName: fullName,
    provider: 'github',
    number: seed.number,
    title: seed.title,
    description: seed.description,
    url: `https://github.com/${fullName}/pull/${seed.number}`,
    state,
    isDraft: seed.isDraft ?? false,
    author: { login: seed.author, avatarUrl: null },
    sourceBranch: seed.sourceBranch,
    targetBranch: 'main',
    headSha: sha(seed.number),
    baseSha: sha(seed.number + 1),
    fileSummary: fileSummary(seed.files),
    createdAt,
    updatedAt,
    checksState: seed.number % 3 === 1 ? 'pending' : seed.number % 3 === 2 ? 'failure' : 'success',
    closedAt: state === 'open' ? null : updatedAt,
    mergedAt: state === 'merged' ? updatedAt : null,
    lastSyncedAt: new Date().toISOString(),
    files: seed.files,
  }
}

function repositoryStore(workspaceId: string, options: { longDescription?: string } = {}) {
  const connectionId = 'mock-connection-shared'
  const now = new Date().toISOString()
  const repos = [
    { name: 'policydesk-web', isPrivate: true, isLinked: true, description: 'Security policy client web application', language: 'TypeScript', starsCount: 48, forksCount: 9 },
    { name: 'payments-api', isPrivate: true, isLinked: true, description: 'Payment processing service and rate limiter', language: 'Python', starsCount: 31, forksCount: 6 },
    { name: 'infra-config', isPrivate: false, isLinked: true, description: 'Terraform modules and deployment manifests', language: 'HCL', starsCount: 14, forksCount: 4 },
    { name: 'docs-site', isPrivate: false, isLinked: false, description: 'Documentation site and policy guides', language: 'MDX', starsCount: 7, forksCount: 2 },
    { name: 'mobile-app', isPrivate: true, isLinked: false, description: 'Companion mobile app for approvals', language: 'TypeScript', starsCount: 19, forksCount: 3 },
  ]
  const repositories = repos.map((repo, index) => ({
    id: `${connectionId}-repo-${index + 1}`,
    connectionId,
    provider: 'github' as const,
    owner: 'acme-labs',
    name: repo.name,
    fullName: `acme-labs/${repo.name}`,
    url: `https://github.com/acme-labs/${repo.name}`,
    defaultBranch: 'main',
    isPrivate: repo.isPrivate,
    description: repo.description,
    language: repo.language,
    starsCount: repo.starsCount,
    forksCount: repo.forksCount,
    visibility: repo.isPrivate ? ('private' as const) : ('public' as const),
    updatedAt: now,
    isLinked: repo.isLinked,
    syncStatus: repo.isLinked ? ('succeeded' as const) : ('idle' as const),
    syncError: null,
    lastSyncedAt: repo.isLinked ? now : null,
    openRequestCount: 0,
  }))
  const files = [
    changedFile(`${connectionId}-file-1`, 'src/payments/charge.ts', 'modified', 14, 3, '@@ -1,3 +1,5 @@\n-export function charge() {}\n+export function charge() {\n+  return gateway.charge()\n+}'),
    changedFile(`${connectionId}-file-2`, 'src/payments/rate-limiter.ts', 'added', 38, 0, '@@ -0,0 +1,3 @@\n+export class RateLimiter {}\n'),
    changedFile(`${connectionId}-file-3`, 'docs/payments.md', 'modified', 6, 0, '@@ -20,0 +21,4 @@\n+Rate limits apply.'),
  ]
  const requests: ReviewRequestDetail[] = [
    reviewRequest(workspaceId, connectionId, {
      repoIndex: 1,
      repoName: 'payments-api',
      number: 214,
      title: 'Add per-customer rate limiting to the charge endpoint',
      description: options.longDescription ?? 'Adds a token bucket limiter in front of `charge` and requires an idempotency key so retries cannot double charge.',
      author: 'priya-shah',
      sourceBranch: 'feat/charge-rate-limit',
      updatedHoursAgo: 2,
      files,
    }),
    reviewRequest(workspaceId, connectionId, {
      repoIndex: 0,
      repoName: 'policydesk-web',
      number: 128,
      title: 'Expire stale sessions on the client',
      description: 'Clears expired tokens before parsing so users land on the login page instead of a broken dashboard.',
      author: 'alex-morgan',
      sourceBranch: 'fix/session-expiry',
      updatedHoursAgo: 5,
      files: [
        changedFile(`${connectionId}-file-4`, 'src/libs/auth/session.ts', 'modified', 4, 1, null),
        changedFile(`${connectionId}-file-5`, 'src/libs/auth/token.ts', 'renamed', 3, 0, null),
      ],
    }),
    reviewRequest(workspaceId, connectionId, {
      repoIndex: 0,
      repoName: 'policydesk-web',
      number: 131,
      title: 'Redesign the policy library empty state',
      description: 'Work in progress. Needs copy review before it is ready.',
      author: 'jordan-lee',
      sourceBranch: 'design/library-empty-state',
      isDraft: true,
      updatedHoursAgo: 9,
      files: [changedFile(`${connectionId}-file-6`, 'src/components/policies-section.tsx', 'modified', 18, 6, null)],
    }),
    reviewRequest(workspaceId, connectionId, {
      repoIndex: 2,
      repoName: 'infra-config',
      number: 57,
      title: 'Rotate staging database credentials',
      description: 'Moves staging credentials to the shared secret store and renames the config file to match production.',
      author: 'sam-okafor',
      sourceBranch: 'ops/rotate-staging-db',
      state: 'merged',
      updatedHoursAgo: 26,
      files: [changedFile(`${connectionId}-file-7`, 'environments/staging/database.tf', 'renamed', 5, 5, null)],
    }),
    reviewRequest(workspaceId, connectionId, {
      repoIndex: 2,
      repoName: 'infra-config',
      number: 52,
      title: 'Pin terraform provider versions',
      description: 'Superseded by the shared module update.',
      author: 'sam-okafor',
      sourceBranch: 'ops/pin-providers',
      state: 'closed',
      updatedHoursAgo: 140,
      files: [changedFile(`${connectionId}-file-8`, 'versions.tf', 'modified', 3, 1, null)],
    }),
  ]
  for (const repository of repositories) {
    repository.openRequestCount = requests.filter((request) => request.repositoryId === repository.id && request.state === 'open').length
  }
  return {
    [workspaceId]: {
      connection: {
        id: connectionId,
        workspaceId,
        provider: 'github' as const,
        installationId: 48213907,
        accountLogin: 'acme-labs',
        accountType: 'Organization' as const,
        status: 'active' as const,
        connectedAt: daysAgo(20),
        lastSyncedAt: now,
        syncError: null,
        manageUrl: 'https://github.com/organizations/acme-labs/settings/installations/48213907',
        repositories,
      },
      requests,
      syncCount: 0,
    },
  }
}

function richStorage(workspaceId: string, options: { longText?: boolean } = {}) {
  const workspaceName = options.longText
    ? 'Northwind Security, Privacy, and Platform Governance — European Union and Asia-Pacific'
    : 'Northwind Security'
  const team: Member[] = [
    member(workspaceId, 'membership-admin', MOCK_USER.id, MOCK_USER.name, MOCK_USER.email, 'owner', 'active', true),
    member(workspaceId, 'membership-sam', 'mock-user-sam', 'Sam Rivera', 'sam.rivera@northwind-security.example', 'reviewer', 'active'),
    member(workspaceId, 'membership-priya', 'mock-user-priya', 'Priya Shah', 'priya.shah@northwind-security.example', 'security_admin', 'active'),
    member(workspaceId, 'membership-jordan', 'mock-user-jordan', 'Jordan Lee', 'jordan.lee@northwind-security.example', 'reviewer', 'active'),
    member(workspaceId, 'membership-okafor', 'mock-user-okafor', 'Samuel Okonkwo-Okafor', 'samuel.okonkwo-okafor@northwind-security.example', 'reviewer', 'active'),
    member(workspaceId, 'membership-invite', null, 'Riley Chen', 'riley.chen@northwind-security.example', 'reviewer', 'invited'),
    member(workspaceId, 'membership-disabled', 'mock-user-casey', 'Casey Morgan', 'casey.morgan@northwind-security.example', 'reviewer', 'disabled'),
  ]
  if (options.longText) {
    team[1].name = 'Samantha Alexandra Rivera-Worthington, Head of Platform Reliability and Incident Command'
    team[1].email = 'samantha.alexandra.rivera-worthington@northwind-security-and-compliance.example'
  }

  const policies: StoredPolicy[] = [
    policy(workspaceId, {
      id: 'shared-policy-secure-review', name: 'Secure code review', status: 'active',
      description: 'Review changes for common security risks before they are merged.',
      labels: ['Engineering', 'Security'], createdBy: 'Priya Shah', createdByRole: 'security_admin', createdAt: daysAgo(12), updatedAt: daysAgo(1),
    }),
    policy(workspaceId, {
      id: 'shared-policy-accessibility', name: 'Accessible product design', status: 'active',
      description: 'Make core user journeys understandable and usable for everyone.',
      labels: ['Product'], createdBy: 'Priya Shah', createdByRole: 'security_admin', effectiveFrom: dateOffset(-2), effectiveUntil: dateOffset(7), createdAt: daysAgo(6), updatedAt: daysAgo(3),
    }),
    policy(workspaceId, {
      id: 'shared-policy-incident', name: 'Incident response basics', status: 'draft',
      description: 'Give teams a consistent process for handling and learning from incidents.',
      labels: ['Operations', 'Security'], createdByRole: 'owner', effectiveFrom: dateOffset(3), effectiveUntil: dateOffset(8), createdAt: daysAgo(4), updatedAt: daysAgo(4),
    }),
    policy(workspaceId, {
      id: 'shared-policy-vendor', name: 'Vendor security assessment', status: 'pending',
      description: 'Check a vendor’s security posture before any workspace data is shared with them.',
      labels: ['Security', 'Operations'], createdByRole: 'owner', submittedBy: MOCK_USER.id, submittedAt: daysAgo(2), createdAt: daysAgo(8), updatedAt: daysAgo(2),
    }),
    policy(workspaceId, {
      id: 'shared-policy-retention', name: 'Data retention', status: 'inactive',
      description: 'Keep customer data only for as long as a documented business need exists.',
      labels: ['Security', 'Product'], createdBy: 'Alex Morgan', createdByRole: 'owner', createdAt: daysAgo(30), updatedAt: daysAgo(9),
    }),
    policy(workspaceId, {
      id: 'shared-policy-devices', name: 'Acceptable use of company devices', status: 'rejected',
      description: 'Describe what people may install and store on a work laptop.',
      labels: ['Operations'], createdByRole: 'owner', submittedBy: MOCK_USER.id, submittedAt: daysAgo(5), createdAt: daysAgo(14), updatedAt: daysAgo(3),
    }),
    policy(workspaceId, {
      id: 'shared-policy-secrets', name: 'Secrets management', status: 'active',
      description: 'Keep credentials in the secret store, rotate them on a schedule, and never commit them to a repository.',
      labels: ['Engineering', 'Security', 'Operations'], createdBy: 'Sam Rivera', createdByRole: null, createdAt: daysAgo(18), updatedAt: daysAgo(6),
    }),
    policy(workspaceId, {
      id: 'shared-policy-access', name: 'Production access review', status: 'pending',
      description: 'Confirm every person with production access still needs it, every quarter.',
      labels: ['Operations'], createdBy: 'Priya Shah', createdByRole: 'security_admin', submittedBy: MOCK_USER.id, submittedAt: daysAgo(1), createdAt: daysAgo(9), updatedAt: daysAgo(1),
    }),
    policy(workspaceId, {
      id: 'shared-policy-encryption', name: 'Encryption standard', status: 'draft',
      description: 'Use strong, current encryption for data at rest and in transit.',
      labels: ['Engineering'], createdBy: 'Alex Morgan', createdByRole: 'owner', createdAt: daysAgo(5), updatedAt: daysAgo(5),
    }),
    policy(workspaceId, {
      id: 'shared-policy-long', name: longName, status: 'active',
      description: longDescription,
      labels: ['Security', longLabel, 'Legal and compliance', 'Data protection'],
      createdBy: 'Priya Shah', createdByRole: 'security_admin', createdAt: daysAgo(22), updatedAt: daysAgo(2),
    }),
  ]

  if (options.longText) {
    const first = policies[0]
    first.name = `${longName} — annual certification, evidence collection, and exception handling`
    first.description = `${longDescription} ${longDescription}`
    first.labels = ['Engineering', longLabel, 'Data protection and records management', 'Legal and compliance']
  }

  const labels = ['Engineering', 'Security', 'Product', 'Operations', longLabel].map((name, index) => ({
    id: `shared-label-${index}`,
    workspaceId,
    name,
    ownerId: MOCK_USER.id,
    createdBy: 'Policy Desk',
    createdAt: new Date(0).toISOString(),
  }))

  const activity = policies.flatMap((item, index) => {
    const type = item.status === 'draft' ? 'draft' : item.effectiveFrom && item.effectiveFrom > dateOffset(0) ? 'scheduled' : 'added'
    return [{
      id: `shared-activity-${index}`,
      workspaceId,
      policyId: item.id,
      policyName: item.name,
      type,
      occurredAt: daysAgo(index + 1),
    }]
  })

  const history = [
    {
      id: 'shared-history-1', workspaceId, policyId: 'shared-policy-vendor', policyName: 'Vendor security assessment',
      policyVersion: 1, action: 'submitted', actorId: MOCK_USER.id, actorName: MOCK_USER.name,
      note: 'Ready for a second admin to review.', selfApproved: false, occurredAt: daysAgo(2),
    },
    {
      id: 'shared-history-2', workspaceId, policyId: 'shared-policy-devices', policyName: 'Acceptable use of company devices',
      policyVersion: 1, action: 'rejected', actorId: 'mock-user-priya', actorName: 'Priya Shah',
      note: 'Add the device return step and the contact for lost devices, then resubmit.', selfApproved: false, occurredAt: daysAgo(3),
    },
  ]

  return {
    workspaceName,
    team,
    policies,
    labels,
    activity,
    history,
    repositories: repositoryStore(workspaceId, { longDescription: options.longText ? `${longDescription} ${longDescription}` : undefined }),
  }
}

export function buildMockSeed(scenario: MockScenario = 'rich'): MockSeed {
  const workspaceId = MOCK_WORKSPACE_ID
  const createdAt = daysAgo(45)

  if (scenario === 'empty') {
    const team = [member(workspaceId, 'membership-admin', MOCK_USER.id, MOCK_USER.name, MOCK_USER.email, 'owner', 'active', true)]
    return {
      scenario,
      workspaceId,
      ids: {
        workspaceId,
        policyId: 'shared-policy-secure-review',
        repositoryId: 'mock-connection-shared-repo-1',
        requestId: 'mock-connection-shared-repo-1-pr-128',
      },
      storage: {
        [MOCK_KEYS.auth]: JSON.stringify(MOCK_USER),
        [MOCK_KEYS.workspaces]: JSON.stringify({ workspaces: [{ id: workspaceId, name: 'New workspace', createdAt }], members: team, joinCodes: [] }),
        [MOCK_KEYS.policies]: '[]',
        [MOCK_KEYS.activity]: '[]',
        [MOCK_KEYS.history]: '[]',
        [MOCK_KEYS.labels]: '[]',
      },
    }
  }

  const data = richStorage(workspaceId, { longText: scenario === 'long-text' })
  const firstPolicy = data.policies[0]
  const firstRequest = data.repositories[workspaceId].requests[0]
  return {
    scenario,
    workspaceId,
    ids: {
      workspaceId,
      policyId: firstPolicy.id,
      repositoryId: firstRequest.repositoryId,
      requestId: firstRequest.id,
    },
    storage: {
      [MOCK_KEYS.auth]: JSON.stringify(MOCK_USER),
      [MOCK_KEYS.workspaces]: JSON.stringify({
        workspaces: [{ id: workspaceId, name: data.workspaceName, createdAt, policyReviewEnabled: true }],
        members: data.team,
        joinCodes: [],
      }),
      [MOCK_KEYS.policies]: JSON.stringify(data.policies),
      [MOCK_KEYS.activity]: JSON.stringify(data.activity),
      [MOCK_KEYS.history]: JSON.stringify(data.history),
      [MOCK_KEYS.labels]: JSON.stringify(data.labels),
      [MOCK_KEYS.repositories]: JSON.stringify(data.repositories),
    },
  }
}

/**
 * Seeds a browser page before it loads. Call this before page.goto.
 * Extra storage (for example the theme) is merged over the scenario.
 */
export async function seedMock(page: Page, scenario: MockScenario = 'rich', extraStorage: Record<string, string> = {}) {
  const seed = buildMockSeed(scenario)
  const storage = { ...seed.storage, ...extraStorage }
  await page.addInitScript((values) => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
  }, storage)
  return seed
}
