/* eslint react-refresh/only-export-components: off -- gallery stories are never hot reloaded */
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet, FieldTitle } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

function Inputs() {
  return <div className="gallery-stack">
    <Input aria-label="Empty" placeholder="name@company.com" />
    <Input aria-label="Filled" defaultValue="Secure code review" />
    <Input aria-label="Disabled" defaultValue="Disabled value" disabled />
    <Input aria-label="Invalid" defaultValue="not-an-email" aria-invalid />
    <Input aria-label="Password" type="password" defaultValue="hunter2hunter2" />
    <Input aria-label="File" type="file" />
  </div>
}

function Textareas() {
  return <div className="gallery-stack">
    <Textarea aria-label="Empty" placeholder="Describe what this policy covers" />
    <Textarea aria-label="Filled" defaultValue={'Review changes for common security risks before they are merged.\nTwo reviewers are required for authentication code.'} />
    <Textarea aria-label="Disabled" defaultValue="Disabled value" disabled />
    <Textarea aria-label="Invalid" defaultValue="Too short" aria-invalid />
  </div>
}

function Labels() {
  return <div className="gallery-stack">
    <Label>Policy name</Label>
    <Label><Switch aria-label="With switch" /> Label around a control</Label>
  </div>
}

function Switches() {
  return <div className="gallery-row">
    <Switch aria-label="Off" />
    <Switch aria-label="On" defaultChecked />
    <Switch aria-label="Disabled off" disabled />
    <Switch aria-label="Disabled on" defaultChecked disabled />
    <Switch aria-label="Small off" size="sm" />
    <Switch aria-label="Small on" size="sm" defaultChecked />
  </div>
}

const roles = [{ value: 'security_admin', label: 'Admin' }, { value: 'reviewer', label: 'Member' }]

function RoleSelect({ label, ...props }: { label: string; defaultValue?: string; disabled?: boolean; invalid?: boolean; size?: 'sm' | 'default' }) {
  return <Select items={roles} defaultValue={props.defaultValue} disabled={props.disabled}>
    <SelectTrigger aria-label={label} aria-invalid={props.invalid} size={props.size}><SelectValue placeholder="Choose a role" /></SelectTrigger>
    <SelectContent>{roles.map((role) => <SelectItem key={role.value} value={role.value}>{role.label}</SelectItem>)}</SelectContent>
  </Select>
}

function Selects() {
  return <div className="gallery-stack">
    <RoleSelect label="Role" />
    <RoleSelect label="Role, chosen" defaultValue="reviewer" />
    <RoleSelect label="Role, small" defaultValue="security_admin" size="sm" />
    <RoleSelect label="Role, disabled" defaultValue="security_admin" disabled />
    <RoleSelect label="Role, invalid" invalid />
  </div>
}

function Fields() {
  return <div className="gallery-stack">
    <FieldSet>
      <FieldLegend>Policy details</FieldLegend>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="field-name">Name</FieldLabel>
          <Input id="field-name" defaultValue="Incident response" />
          <FieldDescription>Shown to everyone in the workspace.</FieldDescription>
        </Field>
        <Field data-invalid>
          <FieldLabel htmlFor="field-summary">Summary</FieldLabel>
          <Input id="field-summary" aria-invalid />
          <FieldError>Enter a summary.</FieldError>
        </Field>
        <FieldSeparator>or</FieldSeparator>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>Require review</FieldTitle>
            <FieldDescription>An admin approves each change.</FieldDescription>
          </FieldContent>
          <Switch aria-label="Require review" defaultChecked />
        </Field>
      </FieldGroup>
    </FieldSet>
  </div>
}

export const formStories = { input: Inputs, textarea: Textareas, label: Labels, switch: Switches, select: Selects, field: Fields }
