import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { PHONE_LAYOUT_QUERY } from '@/libs/hooks/use-mobile'
import { withoutGithubAppReturn } from '@/libs/repositories/callback'
import { useSettingsOverlayStore } from '@/stores/settings-overlay-store'
import { DEFAULT_SECTION, isSectionId, type SectionId } from './sections'

type HistoryState = { settingsOpenedInApp?: boolean; settingsDepth?: number; settingsListBelow?: boolean } | null

/**
 * `?settings=<section>`: the single source of truth for whether Settings is open and where.
 * Entries pushed over the page carry `settingsDepth`, so closing can step back over all of them.
 * `settingsListBelow` is separate: it says the entry just below is the phone list, so Back can pop to it
 * even when the overlay came from a direct link (depth 0).
 */
export function useSettingsParam() {
  const { search, state } = useLocation()
  const navigate = useNavigate()
  const raw = new URLSearchParams(search).get('settings')
  const section: SectionId | null = raw && isSectionId(raw) ? raw : null
  const current = state as HistoryState
  const depth = current?.settingsOpenedInApp ? current.settingsDepth ?? 1 : 0
  const listBelow = current?.settingsListBelow === true

  const withParam = useCallback((value: string | null) => {
    const previous = new URLSearchParams(window.location.search)
    const from = previous.get('settings')
    // Clear a return message when leaving its section, but keep it during role-aware normalization.
    const normalizingGithub = from === 'github' && (value === 'admin-github' || value === 'about')
    const leaving = from !== value && !normalizingGithub
    const params = leaving && previous.has('github_app') ? withoutGithubAppReturn(previous) : previous
    if (leaving) params.delete('github-result')
    if (value === null) params.delete('settings')
    else params.set('settings', value)
    const text = params.toString()
    return text ? `?${text}` : ''
  }, [])

  // Only entries the app really pushed are counted: a direct link keeps depth 0 and closes by dropping the param.
  const keep = depth > 0 || listBelow ? { settingsOpenedInApp: depth > 0, settingsDepth: depth, settingsListBelow: listBelow } : null

  /** Pushes a history entry the first time (so Back closes it) and replaces while already open. */
  const openSettings = useCallback((target?: SectionId | '', opener?: HTMLElement | null) => {
    const store = useSettingsOverlayStore.getState()
    if (opener !== undefined) store.setOpener(opener)
    // The phone opens on the list; a desktop opens on the section last used.
    const value = target ?? (window.matchMedia(PHONE_LAYOUT_QUERY).matches ? '' : store.lastSection)
    const alreadyOpen = new URLSearchParams(window.location.search).has('settings')
    navigate({ search: withParam(value) }, { replace: alreadyOpen, state: alreadyOpen ? keep : { settingsOpenedInApp: true, settingsDepth: 1 } })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate, withParam, depth, listBelow])

  /** Desktop switches replace; the phone list pushes so Back returns to the list. */
  const showSection = useCallback((target: SectionId, { push = false } = {}) => {
    // A direct link (depth 0) stays at 0 so Close drops the parameter; the list below is tracked on its own.
    const pushed = { settingsOpenedInApp: depth > 0, settingsDepth: depth > 0 ? depth + 1 : 0, settingsListBelow: raw === '' }
    navigate({ search: withParam(target) }, push ? { state: pushed } : { replace: true, state: keep })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate, withParam, depth, listBelow, raw])

  const showList = useCallback(() => navigate({ search: withParam('') }, { replace: true, state: keep }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [navigate, withParam, depth, listBelow])

  /** Phone back arrow: one step back when the list is the previous entry, else replace with the list. */
  const backToList = useCallback(() => {
    if (listBelow) navigate(-1)
    else showList()
  }, [listBelow, navigate, showList])

  const closeSettings = useCallback(() => {
    if (depth > 0) navigate(-depth)
    else navigate({ search: withParam(null) }, { replace: true })
  }, [depth, navigate, withParam])

  const normalize = useCallback((value: SectionId | '') => navigate({ search: withParam(value) }, { replace: true, state }), [navigate, state, withParam])

  return { open: raw !== null, raw, section, openSettings, showSection, showList, backToList, closeSettings, normalize, fallback: DEFAULT_SECTION }
}
