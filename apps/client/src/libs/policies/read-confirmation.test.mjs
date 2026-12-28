import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatReadDate,
  getReadConfirmationState,
  needsPolicyReadConfirmation,
  readConfirmationVersion,
} from './read-confirmation.ts'

const basePolicy = {
  id: 'p-1',
  workspaceId: 'w-1',
  name: 'Using AI tools at work',
  description: 'Read this carefully.',
  labels: [],
  status: 'active',
  effectiveFrom: null,
  effectiveUntil: null,
  ownerId: 'u-1',
  createdBy: 'Alex Morgan',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-20T00:00:00Z',
  version: 2,
  submittedBy: null,
  submittedAt: null,
  readConfirmationRequired: true,
  readConfirmationVersion: 2,
  readConfirmedVersion: null,
  readConfirmedAt: null,
  needsReadConfirmation: true,
}

test('formatReadDate renders day-first short month and year', () => {
  assert.equal(formatReadDate('2026-12-27T10:00:00Z'), '27 Dec 2026')
  assert.equal(formatReadDate('2026-06-03T12:00:00Z'), '3 Jun 2026')
})

test('readConfirmationVersion falls back to policy version', () => {
  assert.equal(readConfirmationVersion({ version: 3, readConfirmationVersion: 2 }), 2)
  assert.equal(readConfirmationVersion({ version: 3 }), 3)
})

test('needsPolicyReadConfirmation respects server flag and falls back cleanly', () => {
  assert.equal(needsPolicyReadConfirmation(basePolicy), true)
  assert.equal(needsPolicyReadConfirmation({ ...basePolicy, needsReadConfirmation: false }), false)
  assert.equal(
    needsPolicyReadConfirmation({
      ...basePolicy,
      needsReadConfirmation: undefined,
      readConfirmationRequired: true,
      status: 'active',
      readConfirmationVersion: 2,
      readConfirmedVersion: 1,
    }),
    true,
  )
  assert.equal(
    needsPolicyReadConfirmation({
      ...basePolicy,
      needsReadConfirmation: undefined,
      readConfirmationRequired: true,
      status: 'active',
      readConfirmationVersion: 2,
      readConfirmedVersion: 2,
    }),
    false,
  )
  assert.equal(
    needsPolicyReadConfirmation({
      ...basePolicy,
      needsReadConfirmation: undefined,
      readConfirmationRequired: true,
      status: 'inactive',
      readConfirmationVersion: 2,
      readConfirmedVersion: null,
    }),
    false,
  )
})

test('getReadConfirmationState covers hidden, asked, confirmed, new_version, stale_conflict, turned_off, not_approved, not_required', () => {
  assert.deepEqual(
    getReadConfirmationState({ ...basePolicy, readConfirmationRequired: false, needsReadConfirmation: false }),
    { kind: 'hidden' },
  )

  assert.deepEqual(getReadConfirmationState(basePolicy), {
    kind: 'ask',
    version: 2,
  })

  assert.deepEqual(
    getReadConfirmationState({
      ...basePolicy,
      readConfirmedVersion: 2,
      readConfirmedAt: '2026-12-27T10:00:00Z',
      needsReadConfirmation: false,
    }),
    {
      kind: 'confirmed',
      version: 2,
      confirmedAt: '2026-12-27T10:00:00Z',
    },
  )

  assert.deepEqual(
    getReadConfirmationState({
      ...basePolicy,
      readConfirmedVersion: 1,
      readConfirmedAt: '2026-06-03T12:00:00Z',
      needsReadConfirmation: true,
    }),
    {
      kind: 'new_version',
      version: 2,
      previousVersion: 1,
      previousConfirmedAt: '2026-06-03T12:00:00Z',
    },
  )

  assert.deepEqual(
    getReadConfirmationState(basePolicy, { staleVersion: 3 }),
    { kind: 'stale_conflict', version: 3, previousVersion: null, previousConfirmedAt: null },
  )

  // When the user had read v1 and hit a stale conflict on v3, preserve v1 for "See what changed".
  assert.deepEqual(
    getReadConfirmationState(
      { ...basePolicy, readConfirmationVersion: 3, readConfirmedVersion: 1, readConfirmedAt: '2026-06-03T12:00:00Z' },
      { staleVersion: 3 },
    ),
    { kind: 'stale_conflict', version: 3, previousVersion: 1, previousConfirmedAt: '2026-06-03T12:00:00Z' },
  )

  // When a newer version (v4) arrives after a stale conflict on v3, ignore staleVersion=3 and use policy fields.
  assert.deepEqual(
    getReadConfirmationState(
      { ...basePolicy, readConfirmationVersion: 4, readConfirmedVersion: 1, readConfirmedAt: '2026-06-03T12:00:00Z' },
      { staleVersion: 3 },
    ),
    { kind: 'new_version', version: 4, previousVersion: 1, previousConfirmedAt: '2026-06-03T12:00:00Z' },
  )

  // A policy waiting for approval (pending/draft/rejected) must never be described as off, even with a not_active conflict.
  for (const status of ['draft', 'pending', 'rejected']) {
    assert.deepEqual(
      getReadConfirmationState({ ...basePolicy, status, needsReadConfirmation: false }, { conflict: 'not_active' }),
      { kind: 'not_approved' },
    )
  }

  assert.deepEqual(
    getReadConfirmationState({ ...basePolicy, status: 'inactive', needsReadConfirmation: false }),
    { kind: 'turned_off' },
  )

  assert.deepEqual(
    getReadConfirmationState(basePolicy, { conflict: 'not_active' }),
    { kind: 'turned_off' },
  )

  assert.deepEqual(
    getReadConfirmationState(basePolicy, { conflict: 'not_required' }),
    { kind: 'not_required' },
  )

  // Confirmed earlier version stays visible as confirmed if it matches current read version,
  // even when status is turned off later (the policy keeps the confirmation record).
  assert.deepEqual(
    getReadConfirmationState({
      ...basePolicy,
      status: 'inactive',
      readConfirmedVersion: 2,
      readConfirmedAt: '2026-12-27T10:00:00Z',
      needsReadConfirmation: false,
    }),
    {
      kind: 'confirmed',
      version: 2,
      confirmedAt: '2026-12-27T10:00:00Z',
    },
  )
})
