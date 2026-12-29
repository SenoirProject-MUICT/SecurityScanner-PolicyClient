import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ApiError } from '@/libs/api/client'
import type { ApiKey } from '@/libs/api-keys/types'

export interface ApiKeyRevokeDialogProps {
  apiKey: ApiKey | null
  workspaceName: string
  onClose: () => void
  onRevoke: (keyId: string) => Promise<ApiKey>
  onRefreshKeys: () => Promise<ApiKey[] | undefined>
  onRevoked: (key: ApiKey) => void
  onForbidden: () => void
}

export function ApiKeyRevokeDialog({
  apiKey,
  workspaceName,
  onClose,
  onRevoke,
  onRefreshKeys,
  onRevoked,
  onForbidden,
}: ApiKeyRevokeDialogProps) {
  const { t } = useTranslation('settings')
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')

  function handleOpenChange(open: boolean) {
    if (open || busy || checking) return
    setError('')
    onClose()
  }

  async function handleConfirm() {
    if (!apiKey || busy || checking) return
    setBusy(true)
    setError('')
    try {
      await onRevoke(apiKey.id)
      onRevoked(apiKey)
      onClose()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) {
        onClose()
        onForbidden()
        return
      }
      if (cause instanceof ApiError && cause.status === 404) {
        onRevoked(apiKey)
        onClose()
        return
      }
      // Result unknown (network error, timeout, or 5xx): refresh before letting the user retry.
      setBusy(false)
      setChecking(true)
      setError(t('apiKeys.revoke.checking'))
      try {
        const latest = await onRefreshKeys()
        const refreshed = latest?.find((row) => row.id === apiKey.id)
        if (!refreshed || refreshed.revokedAt) {
          onRevoked(apiKey)
          setError('')
          onClose()
          return
        }
        setError(t('apiKeys.revoke.stillActive'))
      } catch (refreshError) {
        if (refreshError instanceof ApiError && refreshError.status === 403) {
          onClose()
          onForbidden()
          return
        }
        setError(t('apiKeys.revoke.cantConfirm'))
      } finally {
        setChecking(false)
      }
      return
    } finally {
      setBusy(false)
    }
  }

  return (
    <AlertDialog open={Boolean(apiKey)} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="sm:max-w-[460px]">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('apiKeys.revoke.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {apiKey ? (
              <>
                {t('apiKeys.revoke.descBefore', { name: apiKey.name })}<code className="api-key-prefix">{apiKey.prefix}</code>{t('apiKeys.revoke.descAfter', { workspace: workspaceName })}
              </>
            ) : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p className="api-key-error flex items-center gap-2" role="alert">
            {checking && <RefreshCw className="size-4 shrink-0 animate-spin" aria-hidden="true" />}
            <span>{error}</span>
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy || checking}>{t('apiKeys.revoke.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || checking}
            className="bg-(--danger-strong) text-white hover:bg-(--danger-hover)"
            onClick={() => void handleConfirm()}
          >
            {busy ? t('apiKeys.revoke.revoking') : t('apiKeys.revoke.revokeKey')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
