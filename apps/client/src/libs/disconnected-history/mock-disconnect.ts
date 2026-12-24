import type { DisconnectedRepository } from './types'

// The key the mock history reads. Disconnecting and reconnecting in the mock change only its repositories.
const storageKey = 'policy-desk.disconnected-history.v1'
type Store = Record<string, { repositories?: DisconnectedRepository[] }>

function update(workspaceId: string, change: (rows: DisconnectedRepository[]) => DisconnectedRepository[]) {
  const store = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as Store
  const kept = store[workspaceId]
  window.localStorage.setItem(storageKey, JSON.stringify({ ...store, [workspaceId]: { ...kept, repositories: change(kept?.repositories ?? []) } }))
}

/** Keeps the repositories of an account that was just disconnected. */
export const keepMockDisconnected = (workspaceId: string, gone: DisconnectedRepository[]) =>
  update(workspaceId, (rows) => [...gone, ...rows.filter((row) => !gone.some((item) => item.id === row.id))])

/** An account that is connected again takes its repositories back. */
export const restoreMockDisconnected = (workspaceId: string, accountLogin: string) =>
  update(workspaceId, (rows) => rows.filter((row) => row.account_login !== accountLogin))
