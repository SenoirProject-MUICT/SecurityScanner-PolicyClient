/* eslint react-refresh/only-export-components: off -- gallery stories are never hot reloaded */
import { CircleAlertIcon, InboxIcon, ShieldCheckIcon } from 'lucide-react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis } from 'recharts'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ChartContainer, ChartLegend, ChartLegendContent, type ChartConfig } from '@/components/ui/chart'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'

function Alerts() {
  return <div className="gallery-stack">
    <Alert><ShieldCheckIcon /><AlertTitle>Policy published</AlertTitle><AlertDescription>Everyone in the workspace can read it now.</AlertDescription></Alert>
    <Alert variant="destructive"><CircleAlertIcon /><AlertTitle>Sync failed</AlertTitle><AlertDescription>GitHub denied access to this repository.</AlertDescription></Alert>
    <Alert><AlertTitle>With an action</AlertTitle><AlertDescription>Review is turned off.</AlertDescription><AlertAction><Button size="xs" variant="outline">Undo</Button></AlertAction></Alert>
  </div>
}

function Badges() {
  return <div className="gallery-row">
    {(['default', 'secondary', 'destructive', 'outline', 'ghost', 'link'] as const).map((variant) => <Badge key={variant} variant={variant}>{variant}</Badge>)}
    <Badge><ShieldCheckIcon data-icon="inline-start" /> Approved</Badge>
  </div>
}

function Cards() {
  return <div className="gallery-stack">
    <Card>
      <CardHeader><CardTitle>Secure code review</CardTitle><CardDescription>Applies permanently until switched off.</CardDescription><CardAction><Badge variant="secondary">Active</Badge></CardAction></CardHeader>
      <CardContent>Review changes for common security risks before they are merged.</CardContent>
      <CardFooter><Button size="sm" variant="outline">Open</Button></CardFooter>
    </Card>
    <Card size="sm">
      <CardHeader><CardTitle>Small card</CardTitle></CardHeader>
      <CardContent>Tighter spacing for dense lists.</CardContent>
    </Card>
  </div>
}

function Empties() {
  return <Empty>
    <EmptyHeader>
      <EmptyMedia variant="icon"><InboxIcon /></EmptyMedia>
      <EmptyTitle>No policies yet</EmptyTitle>
      <EmptyDescription>Write your first policy to give the team a shared reference.</EmptyDescription>
    </EmptyHeader>
    <EmptyContent><Button>New policy</Button></EmptyContent>
  </Empty>
}

function Separators() {
  return <div className="gallery-stack">
    <span>Above</span><Separator /><span>Below</span>
    <div className="gallery-row" style={{ height: 24 }}><span>Left</span><Separator orientation="vertical" /><span>Right</span></div>
  </div>
}

function Skeletons() {
  return <div className="gallery-stack">
    <Skeleton style={{ width: 48, height: 48, borderRadius: 999 }} />
    <Skeleton style={{ height: 16 }} />
    <Skeleton style={{ height: 16, width: '70%' }} />
    <Skeleton style={{ height: 96 }} />
  </div>
}

const chartData = [{ day: 'Mon', active: 4, draft: 2 }, { day: 'Tue', active: 6, draft: 3 }, { day: 'Wed', active: 5, draft: 1 }, { day: 'Thu', active: 9, draft: 4 }, { day: 'Fri', active: 11, draft: 2 }]
const chartConfig = { active: { label: 'Active', color: 'var(--primary)' }, draft: { label: 'Draft', color: 'var(--muted-foreground)' } } satisfies ChartConfig

function Charts() {
  return <>
    <ChartContainer config={chartConfig} style={{ width: 480, height: 220 }}>
      <BarChart data={chartData}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="active" fill="var(--color-active)" radius={4} isAnimationActive={false} />
        <Bar dataKey="draft" fill="var(--color-draft)" radius={4} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
    <ChartContainer config={chartConfig} style={{ width: 480, height: 220 }}>
      <AreaChart data={chartData}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} />
        <Area dataKey="active" type="monotone" stroke="var(--color-active)" fill="var(--color-active)" fillOpacity={0.2} isAnimationActive={false} />
      </AreaChart>
    </ChartContainer>
  </>
}

function Collapsibles() {
  return <div className="gallery-stack">
    {[true, false].map((open) => <Collapsible key={String(open)} defaultOpen={open}>
      <CollapsibleTrigger render={<Button variant="outline" />}>{open ? 'Open section' : 'Closed section'}</CollapsibleTrigger>
      <CollapsibleContent><p>The content of the section.</p></CollapsibleContent>
    </Collapsible>)}
  </div>
}

export const displayStories = { collapsible: Collapsibles, alert: Alerts, badge: Badges, card: Cards, chart: Charts, empty: Empties, separator: Separators, skeleton: Skeletons }
