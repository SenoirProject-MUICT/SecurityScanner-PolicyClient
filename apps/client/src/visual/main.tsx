// Component gallery for visual tests: /visual.html?story=<name>&theme=<light|dark>.
// The style imports repeat main.tsx and App.tsx, in the same order, so parts look as they do in the app.
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeProvider } from 'next-themes'
import '../index.css'
import '../App.css'
import '../sidebar.css'
import '../layout.css'
import '../onboarding.css'
import '../focus.css'
import './gallery.css'
import { stories } from './stories'

const params = new URLSearchParams(window.location.search)
const name = params.get('story') ?? ''
const theme = params.get('theme') === 'light' ? 'light' : 'dark'
const Story = stories[name]

document.documentElement.classList.toggle('dark', theme === 'dark')

// Not forcedTheme: components that read useTheme(), such as the toaster, would not see it.
createRoot(document.getElementById('root')!).render(
  <ThemeProvider attribute="class" defaultTheme={theme} storageKey={`visual-theme-${theme}`} enableSystem={false} scriptProps={{ type: 'application/json' }}>
    <main className="gallery" data-testid="gallery">
      <TooltipProvider delay={500} closeDelay={300}>{Story ? <Story /> : <p role="alert">Unknown story “{name}”. Available: {Object.keys(stories).join(', ')}</p>}</TooltipProvider>
    </main>
  </ThemeProvider>,
)
