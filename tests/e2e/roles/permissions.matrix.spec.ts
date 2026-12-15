import { pathToFileURL } from 'node:url'
import { expect, test } from '../support/fixtures'

/**
 * A pure check of the client's permission matrix, run against the real module — the same one the
 * app ships. Playwright only transpiles files inside tests/e2e, so the module is loaded by Node's
 * type stripping, the same way `pnpm screenshot` runs its scripts. Playwright runs from the
 * repository root, so the module is found from there.
 */

const MODULE_URL = pathToFileURL(`${process.cwd()}/apps/client/src/libs/workspaces/permissions.ts`).href

type Matrix = {
  read: boolean[]
  ownerOnly: boolean[][]
  writes: boolean[][]
  nullRole: { read: boolean; write: boolean; owner: boolean }
  labels: Record<string, string>
  isOwner: boolean[]
}

const ROLES = ['owner', 'security_admin', 'reviewer']

function computeMatrix(): Promise<Matrix> {
  const script = `
    const m = await import(${JSON.stringify(MODULE_URL)})
    const roles = ${JSON.stringify(ROLES)}
    const byRole = (check) => roles.map((role) => check(role))
    console.log(JSON.stringify({
      read: byRole(m.canRead),
      ownerOnly: [m.canViewWorkspaceSettings, m.canManageMembers, m.canChangeRoles, m.canConnectGitHub, m.canDeleteWorkspace, m.canTransferOwnership, m.canManageAppUpdates].map(byRole),
      writes: [m.canCreatePolicy, m.canWritePolicies, m.canDeletePolicies, m.canChangePolicyStatus, m.canWriteLabels, m.canActOnPullRequests, m.canDraftWithAI].map(byRole),
      nullRole: { read: m.canRead(null), write: m.canWritePolicies(null), owner: m.canViewWorkspaceSettings(null) },
      labels: m.roleLabels,
      isOwner: byRole(m.isWorkspaceOwner),
    }))
  `
  // Loaded at run time: Playwright's loader treats static node: imports in specs as CommonJS.
  return import('node:child_process').then(({ execFileSync }) =>
    JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { encoding: 'utf8' }).trim()) as Matrix,
  )
}

test.skip(({ mode }) => mode === 'stack', 'the stack projects exist for the page specs, not this one')

test.describe('the permission matrix', () => {
  let matrix: Matrix

  test.beforeAll(async () => { matrix = await computeMatrix() })

  test('every role may read, and no role at all may not', () => {
    expect(matrix.read).toEqual([true, true, true])
    expect(matrix.nullRole.read).toBe(false)
  })

  test('workspace administration is the owner’s alone', () => {
    // [owner, security_admin, reviewer] for each owner-only check.
    for (const column of matrix.ownerOnly) expect(column).toEqual([true, false, false])
  })

  test('content writes belong to security admins and the owner', () => {
    for (const column of matrix.writes) expect(column).toEqual([true, true, false])
  })

  test('a null role grants nothing, the owner row is recognisable, and labels are stable', () => {
    expect(matrix.nullRole).toEqual({ read: false, write: false, owner: false })
    expect(matrix.isOwner).toEqual([true, false, false])
    expect(matrix.labels).toEqual({ owner: 'Owner', security_admin: 'Security admin', reviewer: 'Reviewer' })
  })
})
