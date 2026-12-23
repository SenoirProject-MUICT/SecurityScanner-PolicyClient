import { useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { ConnectGithubDialog } from '@/components/github/connect-github-dialog'
import { dismissGithubPrompt, isGithubPromptDismissed } from '@/libs/repositories/github-prompt'
import { useGithubAppStatus } from '@/libs/repositories/hooks'
import { usePlatformRole } from '@/libs/platform/hooks'
import { useCanConnectGithubApp } from '@/libs/workspaces/hooks'
import { useAuth } from '@/stores/auth-store'

const SHOW_DELAY_MS = 400
const RETRY_MS = 500

/**
 * Browser automation (the end-to-end tests) would otherwise meet this offer in front of every page.
 * It stays quiet there unless a test asks for it with `sessionStorage['e2e-github-prompt'] = 'on'`.
 */
function isQuietForAutomation() {
  try { return navigator.webdriver === true && window.sessionStorage.getItem('e2e-github-prompt') !== 'on' } catch { return false }
}

/** True while another modal layer (an update dialog, search, the policy editor) is open. */
const isAnotherModalOpen = () => document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open], [data-slot="dialog-content"][data-open], [data-slot="sheet-content"][data-open]') !== null

/**
 * Offers to connect the GitHub App once, to someone who may do it, when it is not connected yet. Creating the
 * server's first App takes a workspace owner who is also the platform owner.
 * Declining is remembered per person. The connection is still available from Settings.
 */
export function GithubFirstEntryPrompt() {
  const { user } = useAuth()
  const location = useLocation()
  const { canConnect, isLoading } = useCanConnectGithubApp()
  const { status } = useGithubAppStatus()
  const { isPlatformOwner } = usePlatformRole()
  const [open, setOpen] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const userId = user?.id ?? ''
  const isReturn = /[?&](github|github_app)=/.test(location.search)
  const eligible = Boolean(userId) && !isQuietForAutomation() && !isLoading && canConnect && isPlatformOwner && status?.configured === false && !dismissed && !isGithubPromptDismissed(userId) && !isReturn

  useEffect(() => {
    if (!eligible || open) return
    let timer = window.setTimeout(function show() {
      if (isAnotherModalOpen()) { timer = window.setTimeout(show, RETRY_MS); return }
      setOpen(true)
    }, SHOW_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [eligible, open])

  if (!userId) return null
  const remember = () => { dismissGithubPrompt(userId); setDismissed(true) }
  return <ConnectGithubDialog
    open={open}
    onContinue={remember}
    onClose={(why) => { if (why === 'dismissed') remember(); setOpen(false) }}
    restoreFocus={() => window.requestAnimationFrame(() => { const main = document.querySelector('main'); main?.setAttribute('tabindex', '-1'); main?.focus({ preventScroll: true }) })}
  />
}
