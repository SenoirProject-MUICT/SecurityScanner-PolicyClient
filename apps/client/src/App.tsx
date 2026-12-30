import { useEffect } from 'react'
import './App.css'
import './sidebar.css'
import './sidebar-cards.css'
import './layout.css'
import './onboarding.css'
import './focus.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/libs/api/query-client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Toaster } from '@/components/ui/sonner'
import { AppRouter } from './app/router'
import { ThemeProvider, useTheme } from 'next-themes'
import { BRAND } from '@/constants/brand'
import { UpdateGate } from '@/components/update-gate'
import { useIsMobile } from '@/libs/hooks/use-mobile'

// Above a phone's home indicator, so a bottom toast stays readable and tappable.
const MOBILE_TOAST_OFFSET = { bottom: 'calc(12px + env(safe-area-inset-bottom))' } as const

/** The browser chrome colour follows the theme that is actually shown, not only the one chosen. */
function ThemeColorMeta() {
  const { resolvedTheme } = useTheme()
  useEffect(() => {
    if (!resolvedTheme) return
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', resolvedTheme === 'dark' ? '#111813' : '#f6f8f5')
  }, [resolvedTheme])
  return null
}

export default function App() {
  const isMobile = useIsMobile()
  useEffect(() => {
    document.title = BRAND.documentTitle
    document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute('href', BRAND.favicon)
  }, [])

  // The device decides until someone picks Light or Dark; index.html sets the same theme before
  // the first paint, so the app never starts on the wrong one.
  return <ThemeProvider attribute="class" defaultTheme="system" enableSystem storageKey={BRAND.themeStorageKey} scriptProps={{ type: 'application/json' }}><ThemeColorMeta /><QueryClientProvider client={queryClient}><TooltipProvider delay={500} closeDelay={300}><UpdateGate><AppRouter /></UpdateGate></TooltipProvider><Toaster position={isMobile ? 'bottom-center' : 'top-right'} closeButton={isMobile} offset={isMobile ? MOBILE_TOAST_OFFSET : undefined} mobileOffset={isMobile ? MOBILE_TOAST_OFFSET : undefined} /></QueryClientProvider></ThemeProvider>
}
