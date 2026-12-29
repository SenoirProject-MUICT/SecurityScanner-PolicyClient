import type { ComponentType, ReactNode, Ref } from 'react'
import { Link } from 'react-router'
import { AlertCircle, Info, WifiOff } from 'lucide-react'
import { newTabProps } from '@/libs/new-tab'
import { cn } from '@/libs/utils'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyHeader, EmptyMedia } from '@/components/ui/empty'
import { WriteIllustration } from '@/components/illustrations/write-illustration'
import { SearchIllustration } from '@/components/illustrations/search-illustration'
import { UnpluggedIllustration } from '@/components/illustrations/unplugged-illustration'
import { LostPageIllustration } from '@/components/illustrations/lost-page-illustration'
import { LockedIllustration } from '@/components/illustrations/locked-illustration'
import { CaughtUpIllustration } from '@/components/illustrations/caught-up-illustration'
import { OfflineIllustration } from '@/components/illustrations/offline-illustration'

export type StateViewKind =
  | 'empty'
  | 'no-results'
  | 'error'
  | 'not-found'
  | 'no-access'
  | 'done'
  | 'offline'

export type StateViewSize = 'page' | 'section' | 'inline'

export interface StateViewAction {
  label: string
  icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  onClick?: () => void
  /** An app route: stays inside the client, so the page and its language are kept. */
  to?: string
  href?: string
  /** With `href`: open it in a new tab, so nothing on this page is lost. */
  newTab?: boolean
  disabled?: boolean
  /** Under way: the button stays focusable and ignores presses. */
  busy?: boolean
  id?: string
}

export interface StateViewProps {
  kind: StateViewKind
  size?: StateViewSize
  illustration?: ReactNode
  title: string
  description?: string
  action?: StateViewAction
  secondaryAction?: StateViewAction
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6
  /** Lets a caller move focus to the heading, so it is read first. */
  headingRef?: Ref<HTMLHeadingElement>
  /** A small muted line under the actions. */
  quiet?: ReactNode
  className?: string
  'data-testid'?: string
}

function defaultIllustration(kind: StateViewKind): ReactNode {
  switch (kind) {
    case 'empty':
      return <WriteIllustration />
    case 'no-results':
      return <SearchIllustration />
    case 'error':
      return <UnpluggedIllustration />
    case 'not-found':
      return <LostPageIllustration />
    case 'no-access':
      return <LockedIllustration />
    case 'done':
      return <CaughtUpIllustration />
    case 'offline':
      return <OfflineIllustration />
  }
}

function renderActionLink(action: StateViewAction, className?: string) {
  const Icon = action.icon
  const content = (
    <>
      {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
      <span>{action.label}</span>
    </>
  )
  if (action.to && !action.disabled) {
    return (
      <Link to={action.to} className={cn('state-view-link', className)}>
        {content}
      </Link>
    )
  }
  if (action.href && !action.disabled) {
    return (
      <a href={action.href} {...(action.newTab && newTabProps(action.label))} className={cn('state-view-link', className)}>
        {content}
      </a>
    )
  }
  return (
    <button
      type="button"
      onClick={action.onClick}
      disabled={action.disabled}
      className={cn('state-view-link', className)}
    >
      {content}
    </button>
  )
}

function renderPrimaryAction(action: StateViewAction) {
  const Icon = action.icon
  const content = (
    <>
      {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
      <span>{action.label}</span>
    </>
  )
  if (action.to && !action.disabled) {
    return (
      <Button nativeButton={false} render={<Link role="link" to={action.to} />}>
        {content}
      </Button>
    )
  }
  if (action.href && !action.disabled) {
    return (
      <Button nativeButton={false} render={<a href={action.href} {...(action.newTab && newTabProps(action.label))} />}>
        {content}
      </Button>
    )
  }
  return (
    <Button type="button" id={action.id} onClick={action.onClick} disabled={action.disabled || action.busy} focusableWhenDisabled={action.busy} className={cn(action.busy && 'aria-disabled:opacity-50')}>
      {content}
    </Button>
  )
}

export function StateView({
  kind,
  size = 'page',
  illustration,
  title,
  description,
  action,
  secondaryAction,
  headingLevel = 2,
  headingRef,
  quiet,
  className,
  'data-testid': testId,
}: StateViewProps) {
  const role = kind === 'error' ? 'alert' : 'status'

  if (size === 'inline') {
    return (
      <div
        role={role}
        data-slot="state-view"
        data-kind={kind}
        data-size="inline"
        data-testid={testId}
        className={cn('state-view-inline', className)}
      >
        <span>{title}</span>
        {description && <span>{description}</span>}
        {action && renderActionLink(action)}
        {!action && secondaryAction && renderActionLink(secondaryAction)}
      </div>
    )
  }

  const Heading = `h${headingLevel}` as const
  const hasActions = Boolean(action || secondaryAction)

  return (
    <Empty
      role={role}
      data-slot="state-view"
      data-kind={kind}
      data-size={size}
      data-testid={testId}
      className={cn('state-view', `state-view--${size}`, className)}
    >
      <EmptyMedia variant="illustration" className="state-view-media">
        {illustration ?? defaultIllustration(kind)}
      </EmptyMedia>
      <EmptyHeader className="state-view-header">
        <Heading ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="state-view-title">{title}</Heading>
        {description && <p className="state-view-description">{description}</p>}
      </EmptyHeader>
      {hasActions && (
        <EmptyContent className="state-view-actions">
          {action && renderPrimaryAction(action)}
          {secondaryAction && renderActionLink(secondaryAction)}
        </EmptyContent>
      )}
      {quiet && <p className="state-view-quiet">{quiet}</p>}
    </Empty>
  )
}

export interface StateNoticeProps {
  kind?: 'error' | 'offline' | 'info'
  message: string
  action?: StateViewAction
  className?: string
  'data-testid'?: string
}

export function StateNotice({
  kind = 'info',
  message,
  action,
  className,
  'data-testid': testId,
}: StateNoticeProps) {
  const role = kind === 'error' ? 'alert' : 'status'
  const Icon = kind === 'offline' ? WifiOff : kind === 'error' ? AlertCircle : Info

  return (
    <div
      role={role}
      data-slot="state-notice"
      data-kind={kind}
      data-testid={testId}
      className={cn('state-notice', `state-notice--${kind}`, className)}
    >
      <Icon className="state-notice-icon" aria-hidden />
      <span className="state-notice-body">
        <span>{message}</span>
        {action && renderActionLink(action, 'state-notice-action')}
      </span>
    </div>
  )
}
