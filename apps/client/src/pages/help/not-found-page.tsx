import { StateView } from '@/components/state-view/state-view'

export function HelpNotFoundPage() {
  return <StateView
    kind="not-found"
    headingLevel={1}
    title="We couldn’t find that help page"
    description="The address may be mistyped, or the page has moved."
    action={{ label: 'Go to the API guide', href: '/help/api' }}
  />
}
