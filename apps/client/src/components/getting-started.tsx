import { ArrowRight, FileText, FolderGit2, Plus, Sparkles, UsersRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

type Props = {
  isAdmin: boolean
  onCreatePolicy: () => void
  onNavigate: (path: string) => void
}

/** Next steps for a workspace with no policies yet. Each one links to a page that already exists. */
export function GettingStarted({ isAdmin, onCreatePolicy, onNavigate }: Props) {
  const steps = [
    { icon: FileText, title: 'Write your first policy', text: 'Name it, describe what it covers, and set when it applies.', action: <Button className="primary-action" onClick={onCreatePolicy}><Plus data-icon="inline-start" /> Create policy</Button> },
    { icon: Sparkles, title: 'Start from an AI draft', text: 'Describe what you need and check the draft before adding it.', action: link('Draft with AI', '/assistant') },
    isAdmin
      ? { icon: UsersRound, title: 'Invite your team', text: 'Add people by email or share a join code.', action: link('Invite people', '/team') }
      : { icon: UsersRound, title: 'Meet your team', text: 'See who else works in this workspace.', action: link('View team', '/team') },
    { icon: FolderGit2, title: 'Connect GitHub', text: 'Optional. Review pull requests next to your policies.', action: link('Open repositories', '/repositories') },
  ]

  function link(label: string, path: string) {
    return <Button variant="outline" onClick={() => onNavigate(path)}>{label} <ArrowRight data-icon="inline-end" /></Button>
  }

  return <section aria-label="Getting started">
    <Card className="getting-started"><CardContent>
      <ul>
        {steps.map(({ icon: Icon, title, text, action }) => <li key={title}>
          <span className="getting-started-icon"><Icon aria-hidden="true" /></span>
          <span className="getting-started-copy"><strong>{title}</strong><span>{text}</span></span>
          {action}
        </li>)}
      </ul>
    </CardContent></Card>
    <p className="getting-started-note">Your activity, schedule and status charts appear here after you add a policy.</p>
  </section>
}
