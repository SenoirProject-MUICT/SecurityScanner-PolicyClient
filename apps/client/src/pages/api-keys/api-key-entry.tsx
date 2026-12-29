import { useTranslation } from 'react-i18next'
import { useCopyText } from '@/libs/hooks/use-copy-text'
import { CopySelectionDialog } from '@/components/ui/copy-selection'
import { useState } from 'react'
import { Ban, Clock, Copy, MoreHorizontal, TextSelect, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  describeApiKey,
  formatFullDateTime,
  getApiKeyTypeLabel,
  resolveCreatorName,
} from '@/libs/api-keys/describe'
import type { ApiKey } from '@/libs/api-keys/types'
import { useIsMobile } from '@/libs/hooks/use-mobile'

export interface ApiKeyEntryProps {
  apiKey: ApiKey
  now: Date
  memberNames: ReadonlyMap<string, string>
  isNew?: boolean
  atCap: boolean
  onReplace: (key: ApiKey) => void
  onRevoke: (key: ApiKey) => void
}

export function ApiKeyEntry({
  apiKey,
  now,
  memberNames,
  isNew = false,
  atCap,
  onReplace,
  onRevoke,
}: ApiKeyEntryProps) {
  const { t } = useTranslation('settings')
  const isMobile = useIsMobile()
  const [sheetOpen, setSheetOpen] = useState(false)
  const info = describeApiKey(apiKey, now)
  const creator = resolveCreatorName(apiKey.createdBy, memberNames)

  const prefixCopy = useCopyText({ onCopyChange: (copied) => {
    if (copied) toast.success(t('apiKeys.entry.copied'), { description: apiKey.prefix })
  } })
  const CopyIcon = prefixCopy.selectMode ? TextSelect : Copy
  function copyPrefix() {
    setSheetOpen(false)
    void prefixCopy.copy(apiKey.prefix)
  }

  const creatorNode = creator.unavailable ? (
    <Tooltip>
      <TooltipTrigger render={<span className="api-key-creator-unavailable" tabIndex={0} />}>
        {t('apiKeys.describe.unavailable')}
      </TooltipTrigger>
      <TooltipContent>{t('apiKeys.entry.unavailableTooltip')}</TooltipContent>
    </Tooltip>
  ) : (
    creator.name
  )

  return (
    <li className={`api-key-entry${info.isActive ? '' : ' is-inactive'}`} data-testid="api-key-entry">
      <div className="api-key-main">
        <p className="api-key-name">
          <span>{apiKey.name}</span>
          {info.status === 'revoked' && <span className="api-key-badge is-revoked">{t('apiKeys.entry.revokedBadge')}</span>}
          {info.status === 'expired' && <span className="api-key-badge is-expired">{t('apiKeys.entry.expiredBadge')}</span>}
          {info.isActive && isNew && <span className="api-key-badge is-new">{t('apiKeys.entry.newBadge')}</span>}
        </p>
        <p className="api-key-id-line">
          <span className="api-key-type">{getApiKeyTypeLabel(apiKey.scopes)}</span>
          <code className="api-key-prefix">{apiKey.prefix}</code>
        </p>
      </div>

      {info.isActive ? (
        <div className="api-key-actions">
          {!isMobile && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="api-key-revoke-btn"
              aria-label={t('apiKeys.entry.revokeAria', { name: apiKey.name })}
              onClick={() => onRevoke(apiKey)}
            >
              {t('apiKeys.entry.revoke')}
            </Button>
          )}
          {isMobile ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('apiKeys.entry.moreAria', { name: apiKey.name })}
                onClick={() => setSheetOpen(true)}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
              <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
                <SheetContent side="bottom" showCloseButton={false} className="shell-menu-sheet">
                  <SheetGrab onDismiss={() => setSheetOpen(false)} />
                  <SheetHeader>
                    <SheetTitle>{apiKey.name}</SheetTitle>
                    <SheetDescription>
                      <code className="api-key-prefix">{apiKey.prefix}</code>
                    </SheetDescription>
                  </SheetHeader>
                  <div className="grid gap-1 px-2 pb-4">
                    <button
                      type="button"
                      className="api-key-menu-row"
                      disabled={atCap}
                      onClick={() => {
                        setSheetOpen(false)
                        onReplace(apiKey)
                      }}
                    >
                      <RefreshCw aria-hidden="true" />
                      <span>
                        {t('apiKeys.entry.replaceTitle')}
                        <small>{atCap ? t('apiKeys.entry.atCapReason') : t('apiKeys.entry.replaceHelp')}</small>
                      </span>
                    </button>
                    <button type="button" className="api-key-menu-row" onClick={() => void copyPrefix()}>
                      <CopyIcon aria-hidden="true" />
                      <span>{prefixCopy.selectMode ? t('apiKeys.entry.selectText') : t('apiKeys.entry.copyPrefix')}</span>
                      <span className="api-key-menu-end">{apiKey.prefix}</span>
                    </button>
                    <div className="my-1 border-t border-(--border-subtle)" />
                    <button
                      type="button"
                      className="api-key-menu-row is-danger"
                      onClick={() => {
                        setSheetOpen(false)
                        onRevoke(apiKey)
                      }}
                    >
                      <Ban aria-hidden="true" />
                      <span>{t('apiKeys.entry.revokeMenu')}</span>
                    </button>
                  </div>
                </SheetContent>
              </Sheet>
            </>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('apiKeys.entry.moreAria', { name: apiKey.name })}
                  />
                }
              >
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72">
                <DropdownMenuItem
                  disabled={atCap}
                  onClick={() => onReplace(apiKey)}
                >
                  <RefreshCw aria-hidden="true" />
                  <span className="flex flex-col">
                    <span>{t('apiKeys.entry.replaceTitle')}</span>
                    <span className="text-xs text-muted-foreground">
                      {atCap ? t('apiKeys.entry.atCapReason') : t('apiKeys.entry.replaceHelp')}
                    </span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void copyPrefix()}>
                  <CopyIcon aria-hidden="true" />
                  <span>{prefixCopy.selectMode ? t('apiKeys.entry.selectText') : t('apiKeys.entry.copyPrefix')}</span>
                  <span className="ml-auto font-mono text-xs text-muted-foreground">{apiKey.prefix}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-(--danger-text) data-highlighted:text-(--danger-text)"
                  onClick={() => onRevoke(apiKey)}
                >
                  <Ban aria-hidden="true" />
                  <span>{t('apiKeys.entry.revokeMenu')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ) : null}

      <p className="api-key-meta">
        {info.status === 'revoked' && info.revokedDateLabel ? (
          <span title={apiKey.revokedAt ? formatFullDateTime(apiKey.revokedAt) : undefined}>
            {info.revokedDateLabel}
          </span>
        ) : null}
        <span title={apiKey.lastUsedAt ? formatFullDateTime(apiKey.lastUsedAt) : undefined}>
          {info.lastUsedLabel}
        </span>
        {info.status !== 'revoked' && (
          <span
            className={info.expiryTone === 'danger' ? 'is-danger' : info.expiryTone === 'warn' ? 'is-warn' : undefined}
            title={formatFullDateTime(apiKey.expiresAt)}
          >
            {info.expiryLabel}
            {info.expiryTone !== 'normal' && !atCap && (
              <>
                {' · '}
                <button
                  type="button"
                  className="api-keys-link"
                  style={{ color: 'inherit' }}
                  onClick={() => onReplace(apiKey)}
                >
                  {t('apiKeys.entry.replaceIt')}
                </button>
              </>
            )}
          </span>
        )}
        <span title={formatFullDateTime(apiKey.createdAt)}>
          {info.createdDateLabel} {t('apiKeys.entry.by')} {creatorNode}
        </span>
      </p>

      {info.staleMessage && (
        <p className="api-key-nudge">
          <Clock aria-hidden="true" />
          <span>{info.staleMessage}</span>
        </p>
      )}
      {prefixCopy.dialogValue !== null && <CopySelectionDialog value={prefixCopy.dialogValue} label={t('apiKeys.entry.copySelectionLabel')}
        title={t('apiKeys.entry.copySelectionTitle')} onClose={prefixCopy.closeDialog} />}
    </li>
  )
}
