import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MAX_FOLDERS, normalizeGlob } from '@/libs/scanner-setup/folders'
import type { GlobMatch } from '@/libs/scanner-setup'

type Props = {
  kind: 'skill' | 'knowledge'
  heading: string
  values: string[]
  problems: Map<number, string>
  matches: GlobMatch[] | undefined
  onChange: (values: string[]) => void
  disabled?: boolean
}

/** One editable glob per row, with how many files it matches and an example. */
export function FolderList({ kind, heading, values, problems, matches, onChange, disabled }: Props) {
  const noun = kind === 'skill' ? 'Skill folder' : 'Knowledge folder'
  return <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0">
    <legend className="mb-2 text-[length:var(--type-base)] font-semibold">{heading}</legend>
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {values.map((value, index) => {
        const problem = problems.get(index)
        const found = value && !problem ? matches?.find((item) => item.glob === normalizeGlob(value)) : undefined
        const id = `${kind}-folder-${index}`
        return <li key={index}>
          <div className="flex items-center gap-2">
            <Input aria-label={`${noun} ${index + 1}`} aria-invalid={problem ? true : undefined} aria-describedby={`${id}-note`} className="min-w-0 flex-1 font-mono max-sm:h-11" value={value} spellCheck={false} autoComplete="off" onChange={(event) => onChange(values.map((item, at) => at === index ? event.target.value : item))} />
            <Button type="button" variant="ghost" size="icon" className="max-sm:size-11" aria-label={`Remove ${noun.toLowerCase()} ${index + 1}`} onClick={() => onChange(values.filter((_, at) => at !== index))}><X aria-hidden="true" className="size-4" /></Button>
          </div>
          <p id={`${id}-note`} className={problem ? 'mt-1 text-[length:var(--type-sm)] text-[var(--danger-text)]' : 'mt-1 text-[length:var(--type-sm)] text-muted-foreground'}>
            {problem ?? (found ? (found.count ? <>Matches <code className="font-mono">{found.files[0]}</code>{found.count > 1 && ` and ${found.count - 1} more`}</> : 'No files match yet') : ' ')}
          </p>
        </li>
      })}
    </ul>
    {values.length < MAX_FOLDERS && <Button type="button" variant="ghost" size="sm" className="mt-1 -ml-2 max-sm:h-11" onClick={() => onChange([...values, ''])}><Plus aria-hidden="true" className="size-4" />Add a {kind} folder</Button>}
  </fieldset>
}
