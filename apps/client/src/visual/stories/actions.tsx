/* eslint react-refresh/only-export-components: off -- gallery stories are never hot reloaded */
import { ArrowRightIcon, BoldIcon, ItalicIcon, PlusIcon, TrashIcon, UnderlineIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

const variants = ['default', 'outline', 'secondary', 'ghost', 'destructive', 'link'] as const
const sizes = ['xs', 'sm', 'default', 'lg'] as const

function Buttons() {
  return <>
    <div className="gallery-row">{variants.map((variant) => <Button key={variant} variant={variant}>{variant}</Button>)}</div>
    <div className="gallery-row">{variants.map((variant) => <Button key={variant} variant={variant} disabled>{variant}</Button>)}</div>
    <div className="gallery-row">{sizes.map((size) => <Button key={size} size={size}>Size {size}</Button>)}</div>
    <div className="gallery-row">
      <Button><PlusIcon data-icon="inline-start" /> New policy</Button>
      <Button variant="outline">Continue <ArrowRightIcon data-icon="inline-end" /></Button>
      <Button size="icon-xs" aria-label="Delete"><TrashIcon /></Button>
      <Button size="icon-sm" aria-label="Delete"><TrashIcon /></Button>
      <Button size="icon" aria-label="Delete"><TrashIcon /></Button>
      <Button size="icon-lg" aria-label="Delete"><TrashIcon /></Button>
      <Button aria-invalid>Invalid</Button>
    </div>
  </>
}

function CopyButtons() {
  return <div className="gallery-row">
    <CopyButton content="text" aria-label="Copy" variant="outline" />
    <CopyButton content="text" aria-label="Copied" variant="outline" isCopied />
    <CopyButton content="text" size="default">Copy code</CopyButton>
    <CopyButton content="text" aria-label="Copy" variant="ghost" disabled />
  </div>
}

function Toggles() {
  return <>
    <div className="gallery-row">
      <Toggle aria-label="Bold"><BoldIcon /></Toggle>
      <Toggle aria-label="Bold, on" defaultPressed><BoldIcon /></Toggle>
      <Toggle variant="outline">Outline</Toggle>
      <Toggle variant="outline" defaultPressed>Outline on</Toggle>
      <Toggle disabled>Disabled</Toggle>
    </div>
    <div className="gallery-row">
      <Toggle size="sm" variant="outline">Small</Toggle>
      <Toggle variant="outline">Default</Toggle>
      <Toggle size="lg" variant="outline">Large</Toggle>
    </div>
  </>
}

function ToggleGroups() {
  return <>
    <ToggleGroup defaultValue={['bold']} aria-label="Formatting">
      <ToggleGroupItem value="bold" aria-label="Bold"><BoldIcon /></ToggleGroupItem>
      <ToggleGroupItem value="italic" aria-label="Italic"><ItalicIcon /></ToggleGroupItem>
      <ToggleGroupItem value="underline" aria-label="Underline"><UnderlineIcon /></ToggleGroupItem>
    </ToggleGroup>
    <ToggleGroup variant="outline" spacing={0} defaultValue={['30']} aria-label="Range">
      <ToggleGroupItem value="7">7 days</ToggleGroupItem>
      <ToggleGroupItem value="30">30 days</ToggleGroupItem>
      <ToggleGroupItem value="90">90 days</ToggleGroupItem>
    </ToggleGroup>
  </>
}

export const actionStories = { button: Buttons, 'copy-button': CopyButtons, toggle: Toggles, 'toggle-group': ToggleGroups }
