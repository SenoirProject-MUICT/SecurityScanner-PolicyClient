import { useEffect } from 'react'
import './App.css'
import './sidebar.css'
import './layout.css'
import './onboarding.css'
import './focus.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/libs/api/query-client'
import { Toaster } from '@/components/ui/sonner'
import { AppRouter } from './app/router'
import { ThemeProvider } from 'next-themes'
import { BRAND } from '@/constants/brand'
import { UpdateGate } from '@/components/update-gate'
import { useIsMobile } from '@/libs/hooks/use-mobile'

// Above a phone's home indicator, so a bottom toast stays readable and tappable.
const MOBILE_TOAST_OFFSET = { bottom: 'calc(12px + env(safe-area-inset-bottom))' } as const

export default function App() {
  const isMobile = useIsMobile()
  useEffect(() => {
    document.title = BRAND.documentTitle
    document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute('href', BRAND.favicon)
  }, [])

  return <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} storageKey={BRAND.themeStorageKey} scriptProps={{ type: 'application/json' }}><QueryClientProvider client={queryClient}><UpdateGate><AppRouter /></UpdateGate><Toaster position={isMobile ? 'bottom-center' : 'top-right'} closeButton={isMobile} offset={isMobile ? MOBILE_TOAST_OFFSET : undefined} mobileOffset={isMobile ? MOBILE_TOAST_OFFSET : undefined} /></QueryClientProvider></ThemeProvider>
}
