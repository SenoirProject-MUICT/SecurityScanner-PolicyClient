import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

type Choice = ReactElement<{ label: string; children?: ReactNode }>

/** One choice's content. HelpChoices reads it and draws it as a tab. */
export function HelpChoice({ children }: { label: string; children?: ReactNode }) {
  return children
}

/** The same thing for several tools: pick yours. */
export function HelpChoices({ children }: { children?: ReactNode }) {
  const choices = Children.toArray(children).filter(isValidElement) as Choice[]
  return <Tabs className="choices" defaultValue={choices[0]?.props.label}>
    <TabsList className="seg" aria-label="Choose a tool">
      {choices.map(({ props }) => <TabsTrigger key={props.label} value={props.label}>{props.label}</TabsTrigger>)}
    </TabsList>
    {choices.map(({ props }) => <TabsContent key={props.label} value={props.label} className="choice">{props.children}</TabsContent>)}
  </Tabs>
}
