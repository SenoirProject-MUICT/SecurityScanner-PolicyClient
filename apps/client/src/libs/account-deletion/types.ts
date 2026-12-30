export type AccountDeletionBlocker =
  | { kind: 'platform_owner' }
  | {
      kind: 'workspace_owner'
      workspaceId: string
      name: string | null
      state: 'active' | 'deleted' | 'purging' | null
    }

export type AccountDeletionPreview = {
  canDelete: boolean
  blockers: AccountDeletionBlocker[]
  affectedKeyCount: number
  affectedWorkspaceCount: number
  revision: number
}

export type AccountDeletionConfirmInput = {
  currentPassword: string
  revision: number
  /** A fresh 6-digit authenticator code when two-step sign-in is on. */
  totpCode?: string
}

export type AccountDeletionConfirmation = {
  confirmationToken: string
  expiresAt: string
}

export type AccountDeletionAcceptInput = {
  confirmationToken: string
  revision: number
  typedConfirmation: 'DELETE'
}

export type AccountDeletionAccepted = {
  state: 'deleting'
  statusToken: string
  expiresAt: string
}

export type AccountDeletionState = 'deleting' | 'deleted' | 'delayed'

export type AccountDeletionService = {
  preview(): Promise<AccountDeletionPreview>
  confirm(input: AccountDeletionConfirmInput): Promise<AccountDeletionConfirmation>
  accept(input: AccountDeletionAcceptInput, idempotencyKey: string): Promise<AccountDeletionAccepted>
  /** Uses the short-lived receipt only; no account session is required. */
  status(statusToken: string): Promise<AccountDeletionState>
}
