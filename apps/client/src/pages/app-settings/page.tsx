import './page.css'

/**
 * Placeholder for the App settings route. The page header follows the shared design
 * language; the settings themselves land in a later change.
 */
export function AppSettingsPage() {
  return <div className="app-page">
    <header className="app-page-header">
      <h1>App settings</h1>
      <p>Preferences that follow you across every workspace.</p>
    </header>
    <p className="app-page-empty">Nothing to set here yet. Account and workspace settings are available from the sidebar.</p>
  </div>
}
