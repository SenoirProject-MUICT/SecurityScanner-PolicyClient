import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatWaitingLabel,
  highlightSegments,
  MAX_QUERY_LENGTH,
  normalizeServerQuery,
  shouldQueryServer,
} from './query.ts'
import {
  MAX_RECENT_ITEMS,
  RECENT_SEARCH_STORAGE_KEY,
  clearRecentSearches,
  isSafeInternalPath,
  pruneRecentSearches,
  readRecentSearches,
  recordRecentSearch,
} from './recent.ts'
import { canOpenSearchItem, filterLocalItems, groupSearchItems } from './match.ts'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: (key) => { map.delete(key) },
    clear: () => { map.clear() },
  }
}

describe('search query normalization', () => {
  it('skips empty and single non-digit characters', () => {
    assert.equal(shouldQueryServer(''), false)
    assert.equal(shouldQueryServer('   '), false)
    assert.equal(shouldQueryServer('a'), false)
    assert.equal(shouldQueryServer('#'), false)
  })

  it('allows single digits, #number, and 2+ character text', () => {
    assert.equal(shouldQueryServer('7'), true)
    assert.equal(shouldQueryServer('#7'), true)
    assert.equal(shouldQueryServer('#214'), true)
    assert.equal(shouldQueryServer('ab'), true)
    assert.equal(shouldQueryServer('ไทย'), true)
  })

  it('trims whitespace and caps query length at 100 chars', () => {
    assert.equal(normalizeServerQuery('  refund  '), 'refund')
    assert.equal(normalizeServerQuery('a'.repeat(150)).length, MAX_QUERY_LENGTH)
  })
})

describe('highlightSegments', () => {
  it('splits matching substrings case-insensitively without HTML', () => {
    const segs = highlightSegments('Customer Refunds Policy', 'refund')
    assert.deepEqual(segs, [
      { text: 'Customer ', match: false },
      { text: 'Refund', match: true },
      { text: 's Policy', match: false },
    ])
  })

  it('handles special characters and markup literally', () => {
    const input = '<img src=x onerror=alert(1)> 100%_test'
    const segs = highlightSegments(input, '%_')
    assert.deepEqual(segs, [
      { text: '<img src=x onerror=alert(1)> 100', match: false },
      { text: '%_', match: true },
      { text: 'test', match: false },
    ])
  })
})

describe('permissions & safe paths', () => {
  it('rejects external and dangerous paths', () => {
    assert.equal(isSafeInternalPath('/policies/123'), true)
    assert.equal(isSafeInternalPath('?settings=appearance'), true)
    assert.equal(isSafeInternalPath('javascript:alert(1)'), false)
    assert.equal(isSafeInternalPath('//evil.com/path'), false)
    assert.equal(isSafeInternalPath('https://evil.com'), false)
    assert.equal(isSafeInternalPath('policies/123'), false)
  })

  it('enforces role, platform-owner, and feature-flag checks', () => {
    const base = { draftWithAiEnabled: true, isPlatformOwner: false, hasOwnershipOffer: false }

    const reviewItem = { group: 'reviews', requiredPermission: 'reviewScans' }
    assert.equal(canOpenSearchItem(reviewItem, { ...base, role: 'owner' }), true)
    assert.equal(canOpenSearchItem(reviewItem, { ...base, role: 'security_admin' }), true)
    assert.equal(canOpenSearchItem(reviewItem, { ...base, role: 'reviewer' }), false)

    const memberItem = { group: 'members', requiredPermission: 'manageMembers' }
    assert.equal(canOpenSearchItem(memberItem, { ...base, role: 'owner' }), true)
    assert.equal(canOpenSearchItem(memberItem, { ...base, role: 'security_admin' }), false)
    assert.equal(canOpenSearchItem(memberItem, { ...base, role: 'reviewer' }), false)

    const wsSetting = { group: 'pages', requiredPermission: 'workspaceSettings' }
    assert.equal(canOpenSearchItem(wsSetting, { ...base, role: 'owner' }), true)
    assert.equal(canOpenSearchItem(wsSetting, { ...base, role: 'security_admin' }), false)

    const adminItem = { group: 'pages', requiredPermission: 'platformOwner' }
    assert.equal(canOpenSearchItem(adminItem, { ...base, role: 'owner', isPlatformOwner: false }), false)
    assert.equal(canOpenSearchItem(adminItem, { ...base, role: 'reviewer', isPlatformOwner: true }), true)

    const draftItem = { group: 'pages', requiredPermission: 'draftWithAi' }
    assert.equal(canOpenSearchItem(draftItem, { ...base, role: 'security_admin', draftWithAiEnabled: true }), true)
    assert.equal(canOpenSearchItem(draftItem, { ...base, role: 'security_admin', draftWithAiEnabled: false }), false)
    assert.equal(canOpenSearchItem(draftItem, { ...base, role: 'reviewer', draftWithAiEnabled: true }), false)
  })
})

describe('recent search storage', () => {
  it('stores at most 5 items per account and workspace, newest first', () => {
    const storage = createMemoryStorage()
    const perms = { role: 'owner', isPlatformOwner: false, hasOwnershipOffer: false, draftWithAiEnabled: true }
    for (let i = 1; i <= 7; i += 1) {
      recordRecentSearch(storage, 'user-1', 'ws-1', {
        id: `pol-${i}`,
        group: 'policies',
        title: `Policy ${i}`,
        subtitle: '',
        to: `/policies/pol-${i}`,
        icon: 'policy',
      })
    }
    const items = readRecentSearches(storage, 'user-1', 'ws-1', perms)
    assert.equal(items.length, MAX_RECENT_ITEMS)
    assert.deepEqual(items.map((item) => item.id), ['pol-7', 'pol-6', 'pol-5', 'pol-4', 'pol-3'])
  })

  it('keeps items per workspace and wipes them when another user reads or signs in', () => {
    const storage = createMemoryStorage()
    const perms = { role: 'owner', isPlatformOwner: false, hasOwnershipOffer: false, draftWithAiEnabled: true }
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'pol-1', group: 'policies', title: 'Secret A', subtitle: '', to: '/policies/pol-1', icon: 'policy',
    })
    recordRecentSearch(storage, 'user-1', 'ws-2', {
      id: 'pol-2', group: 'policies', title: 'Secret B', subtitle: '', to: '/policies/pol-2', icon: 'policy',
    })

    assert.deepEqual(readRecentSearches(storage, 'user-1', 'ws-1', perms).map((i) => i.id), ['pol-1'])
    assert.deepEqual(readRecentSearches(storage, 'user-1', 'ws-2', perms).map((i) => i.id), ['pol-2'])

    // Another account wipes the previous account's recent items.
    assert.deepEqual(readRecentSearches(storage, 'user-2', 'ws-1', perms), [])
    assert.deepEqual(readRecentSearches(storage, 'user-1', 'ws-1', perms), [])
  })

  it('clears all recent items on clearRecentSearches and drops revoked items', () => {
    const storage = createMemoryStorage()
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'rev-1', group: 'reviews', title: 'Review 1', subtitle: 'repo #1', to: '/security-reviews/rev-1', icon: 'review', requiredPermission: 'reviewScans',
    })
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'pol-1', group: 'policies', title: 'Policy 1', subtitle: '', to: '/policies/pol-1', icon: 'policy',
    })
    // Now user is downgraded to reviewer: review item is dropped, policy stays.
    const reviewerItems = readRecentSearches(storage, 'user-1', 'ws-1', {
      role: 'reviewer', isPlatformOwner: false, hasOwnershipOffer: false, draftWithAiEnabled: true,
    })
    assert.deepEqual(reviewerItems.map((i) => i.id), ['pol-1'])

    clearRecentSearches(storage)
    assert.deepEqual(readRecentSearches(storage, 'user-1', 'ws-1', {
      role: 'owner', isPlatformOwner: false, hasOwnershipOffer: false, draftWithAiEnabled: true,
    }), [])
  })

  it('drops tampered entries with unsafe URLs', () => {
    const storage = createMemoryStorage()
    storage.setItem('zentra.search.recent.v1', JSON.stringify({
      version: 1,
      ownerUserId: 'user-1',
      workspaces: {
        'ws-1': [
          { id: 'bad', group: 'policies', title: 'XSS', subtitle: '', to: 'javascript:alert(1)', icon: 'policy' },
          { id: 'ok', group: 'policies', title: 'Safe', subtitle: '', to: '/policies/1', icon: 'policy' },
        ],
      },
    }))
    const items = readRecentSearches(storage, 'user-1', 'ws-1', {
      role: 'owner', isPlatformOwner: false, hasOwnershipOffer: false, draftWithAiEnabled: true,
    })
    assert.deepEqual(items.map((i) => i.id), ['ok'])
  })

  it('prunes items for a lowered role from storage while keeping allowed items', () => {
    const storage = createMemoryStorage()
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'rev-1', group: 'reviews', title: 'Secret review', subtitle: 'repo #1', to: '/security-reviews/rev-1', icon: 'review', requiredPermission: 'reviewScans',
    })
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'mem-1', group: 'members', title: 'Priya Shah', subtitle: 'Security admin', to: '/workspace-management?section=members', icon: 'member', requiredPermission: 'manageMembers',
    })
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'adm-1', group: 'pages', title: 'Maintenance', subtitle: 'Administration', to: '?settings=admin-maintenance', icon: 'settings', requiredPermission: 'platformOwner',
    })
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'pol-1', group: 'policies', title: 'Public policy', subtitle: '', to: '/policies/pol-1', icon: 'policy',
    })

    // Prune with lowered role (reviewer); platform-owner flag unknown so adm-1 is preserved until known.
    pruneRecentSearches(storage, 'user-1', {
      allowedWorkspaceIds: ['ws-1'],
      rolesByWorkspace: { 'ws-1': 'reviewer' },
    })
    const raw = JSON.parse(storage.getItem(RECENT_SEARCH_STORAGE_KEY))
    assert.deepEqual(raw.workspaces['ws-1'].map((i) => i.id), ['pol-1', 'adm-1'])

    // Once platform-owner status is known to be false, adm-1 is deleted too.
    pruneRecentSearches(storage, 'user-1', {
      allowedWorkspaceIds: ['ws-1'],
      rolesByWorkspace: { 'ws-1': 'reviewer' },
      isPlatformOwner: false,
    })
    const rawAfter = JSON.parse(storage.getItem(RECENT_SEARCH_STORAGE_KEY))
    assert.deepEqual(rawAfter.workspaces['ws-1'].map((i) => i.id), ['pol-1'])
  })

  it('prunes items of lost workspaces from storage and removes key when empty', () => {
    const storage = createMemoryStorage()
    recordRecentSearch(storage, 'user-1', 'ws-kept', {
      id: 'pol-1', group: 'policies', title: 'Kept policy', subtitle: '', to: '/policies/pol-1', icon: 'policy',
    })
    recordRecentSearch(storage, 'user-1', 'ws-lost', {
      id: 'pol-2', group: 'policies', title: 'Lost workspace secret', subtitle: '', to: '/policies/pol-2', icon: 'policy',
    })

    pruneRecentSearches(storage, 'user-1', {
      allowedWorkspaceIds: ['ws-kept'],
      rolesByWorkspace: { 'ws-kept': 'owner' },
    })
    const raw = JSON.parse(storage.getItem(RECENT_SEARCH_STORAGE_KEY))
    assert.deepEqual(Object.keys(raw.workspaces), ['ws-kept'])

    // Losing the last workspace removes the entire storage key.
    pruneRecentSearches(storage, 'user-1', { allowedWorkspaceIds: [] })
    assert.equal(storage.getItem(RECENT_SEARCH_STORAGE_KEY), null)
  })

  it('does not delete stored items when the workspace list or role is unknown', () => {
    const storage = createMemoryStorage()
    recordRecentSearch(storage, 'user-1', 'ws-1', {
      id: 'rev-1', group: 'reviews', title: 'Review', subtitle: 'repo #1', to: '/security-reviews/rev-1', icon: 'review', requiredPermission: 'reviewScans',
    })
    recordRecentSearch(storage, 'user-1', 'ws-2', {
      id: 'pol-2', group: 'policies', title: 'Policy', subtitle: '', to: '/policies/pol-2', icon: 'policy',
    })

    pruneRecentSearches(storage, 'user-1', {})
    const raw = JSON.parse(storage.getItem(RECENT_SEARCH_STORAGE_KEY))
    assert.deepEqual(Object.keys(raw.workspaces).sort(), ['ws-1', 'ws-2'])
    assert.deepEqual(raw.workspaces['ws-1'].map((i) => i.id), ['rev-1'])
  })
})

describe('local matching and grouping', () => {
  it('ranks exact prefix before contains and groups in approved order', () => {
    const items = [
      { id: 'p2', group: 'policies', title: 'Customer refund rules', subtitle: '', keywords: '', to: '/policies/p2', icon: 'policy' },
      { id: 'p1', group: 'policies', title: 'Refund approval', subtitle: '', keywords: '', to: '/policies/p1', icon: 'policy' },
      { id: 'h1', group: 'help', title: 'Refund guide', subtitle: '', keywords: '', to: '/help/scanner', icon: 'help' },
    ]
    const matched = filterLocalItems(items, 'refund')
    const grouped = groupSearchItems(matched)
    assert.deepEqual(grouped.map((g) => g.group), ['policies', 'help'])
    assert.deepEqual(grouped[0].items.map((i) => i.id), ['p1', 'p2'])
  })

  it('omits policy second line when matched in title and shows matching detail otherwise', () => {
    const items = [
      {
        id: 'p1',
        group: 'policies',
        title: 'Refund wording',
        subtitle: '',
        keywords: 'Refund wording money delivery',
        matchDetails: ['money · delivery', 'Keep delivery refund messages plain'],
        to: '/policies/p1',
        icon: 'policy',
      },
    ]
    assert.equal(filterLocalItems(items, 'refund')[0].subtitle, '')
    assert.equal(filterLocalItems(items, 'money')[0].subtitle, 'money · delivery')
  })
})

describe('formatWaitingLabel', () => {
  it('formats waiting review age clearly', () => {
    const now = Date.parse('2026-12-28T12:00:00Z')
    assert.equal(formatWaitingLabel('2026-12-28T11:45:00Z', now), 'Waiting')
    assert.equal(formatWaitingLabel('2026-12-28T10:30:00Z', now), 'Waiting, 1 hour')
    assert.equal(formatWaitingLabel('2026-12-28T07:00:00Z', now), 'Waiting, 5 hours')
    assert.equal(formatWaitingLabel('2026-12-27T11:00:00Z', now), 'Waiting, 1 day')
    assert.equal(formatWaitingLabel('2026-12-25T10:00:00Z', now), 'Waiting, 3 days')
    assert.equal(formatWaitingLabel('not-a-date', now), 'Waiting')
    assert.equal(formatWaitingLabel(null, now), 'Waiting')
  })
})
