import { apiRequest, ApiRoute, HttpMethod } from '@/libs/api/client'
import type {
  AccountDeletionAcceptInput,
  AccountDeletionAccepted,
  AccountDeletionConfirmation,
  AccountDeletionConfirmInput,
  AccountDeletionPreview,
  AccountDeletionService,
  AccountDeletionState,
} from './types'

export const apiAccountDeletionService: AccountDeletionService = {
  async preview() {
    return apiRequest<AccountDeletionPreview>(ApiRoute.auth.accountDeletion)
  },
  async confirm(input: AccountDeletionConfirmInput) {
    const data: Record<string, unknown> = {
      currentPassword: input.currentPassword,
      revision: input.revision,
    }
    if (input.totpCode) data.totpCode = input.totpCode
    return apiRequest<AccountDeletionConfirmation>(ApiRoute.auth.accountDeletionConfirmation, {
      method: HttpMethod.Post,
      data,
    })
  },
  async accept(input: AccountDeletionAcceptInput, idempotencyKey: string) {
    return apiRequest<AccountDeletionAccepted>(ApiRoute.auth.accountDeletionAccept, {
      method: HttpMethod.Post,
      data: {
        confirmationToken: input.confirmationToken,
        revision: input.revision,
        typedConfirmation: input.typedConfirmation,
      },
      headers: { 'Idempotency-Key': idempotencyKey },
    })
  },
  async status(statusToken: string) {
    // The receipt alone authorizes this read; the account session has already ended.
    const data = await apiRequest<{ state: AccountDeletionState }>(
      ApiRoute.auth.accountDeletionStatus,
      { method: HttpMethod.Post, data: { statusToken } },
      false,
    )
    return data.state
  },
}
