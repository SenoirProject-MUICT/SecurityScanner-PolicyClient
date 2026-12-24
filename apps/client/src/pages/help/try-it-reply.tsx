import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StateView } from '@/components/state-view/state-view'
import { KeyIllustration } from '@/components/illustrations/key-illustration'
import { LockedIllustration } from '@/components/illustrations/locked-illustration'
import { SearchIllustration } from '@/components/illustrations/search-illustration'
import { WaitingIllustration } from '@/components/illustrations/waiting-illustration'
import { HelpCopy } from './help-copy'
import type { Answer, Asked, TryReply } from './use-try-call'

// The server's own words, which tell apart answers that share a status.
const WRONG_SCOPE = 'This API key does not have the scope this endpoint needs.'
const WRONG_WORKSPACE = 'This API key cannot access this workspace.'
const TOO_MANY_BAD_KEYS = 'This API key was rejected too many times. Try again in a few minutes.'
const BUSY = 'The API is busy. Try again in a moment.'

const STATUS_NAMES: Record<number, string> = {
  200: 'OK', 304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  413: 'Content Too Large', 422: 'Unprocessable', 429: 'Too Many Requests', 500: 'Server Error',
  502: 'Bad Gateway', 503: 'Unavailable', 504: 'Gateway Timeout',
}
const SHOWN_LINES = 200
const PAGE_NAMES = { all: 'All policies', list: 'A page at a time' }

const counted = (count: number, one: string, many: string) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

type Props = {
  reply: TryReply
  blocked: boolean
  /** The curl command for the form as it stands, with a placeholder where the key goes. */
  curl: string
  secondsLeft: number
  onCancel: () => void
  onRetry: () => void
  onSendWithoutEtag: () => void
  onSwitch: (endpoint: Asked['endpoint']) => void
}

export function TryReplyArea({ reply, blocked, curl, secondsLeft, onCancel, onRetry, onSendWithoutEtag, onSwitch }: Props) {
  if (blocked) return <StateView
    kind="error"
    size="section"
    illustration={<LockedIllustration />}
    title="Try it is off on this server"
    description="This server is not on https, so your key could be read on the way. Nothing was sent. Ask your administrator to turn on HTTPS, or call it from the server itself."
    secondaryAction={{ label: 'Read the guide', href: '/help/api' }}
  />

  if (reply.state === 'idle') return <StateView
    kind="empty"
    size="section"
    illustration={<KeyIllustration />}
    title="Send your first call"
    description="Paste a key above and press Send. The reply shows up here."
    secondaryAction={{ label: 'Where do I get a key?', href: '/help/api#get-a-key' }}
  />

  if (reply.state === 'sending') return <>
    <p className="say" role="status">Sending… <button type="button" className="textbtn" onClick={onCancel}>Cancel</button></p>
    <div className="waiting" aria-hidden="true">
      <Skeleton className="h-3 w-1/6" />
      <Skeleton className="h-3 w-3/5" />
      <Skeleton className="h-3 w-2/5" />
      <Skeleton className="h-3 w-3/4" />
    </div>
  </>

  if (reply.state === 'network') return <NoAnswer timedOut={reply.timedOut} curl={curl} onRetry={onRetry} />

  return <Answered key={reply.call} answer={reply} secondsLeft={secondsLeft} onRetry={onRetry} onSendWithoutEtag={onSendWithoutEtag} onSwitch={onSwitch} />
}

function NoAnswer({ timedOut, curl, onRetry }: { timedOut: boolean; curl: string; onRetry: () => void }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'blocked'>('no')
  const command = useRef<HTMLElement>(null)

  // A refused copy shows the command selected, so one key press is enough.
  useEffect(() => {
    if (copied === 'blocked' && command.current) window.getSelection()?.selectAllChildren(command.current)
  }, [copied])

  return <>
    <StateView
      kind="error"
      size="section"
      title="No answer from the server"
      description={`${timedOut ? 'Nothing came back in 30 seconds.' : 'The call did not get through.'} Check your connection and the server address, then try again.`}
      action={{ label: 'Try again', onClick: onRetry }}
      secondaryAction={{
        label: copied === 'yes' ? 'Copied' : 'Copy as curl instead',
        onClick: () => void (async () => navigator.clipboard.writeText(curl))().then(() => setCopied('yes'), () => setCopied('blocked')),
      }}
    />
    {copied === 'blocked' && <div className="help-article try-code">
      <p role="status">Your browser blocked copying. The command is selected, so press Ctrl C or ⌘ C.</p>
      <figure className="codebox"><pre><code ref={command}>{curl}</code></pre></figure>
    </div>}
  </>
}

type AnsweredProps = Pick<Props, 'secondsLeft' | 'onRetry' | 'onSendWithoutEtag' | 'onSwitch'> & { answer: Answer }

function Answered({ answer, secondsLeft, onRetry, onSendWithoutEtag, onSwitch }: AnsweredProps) {
  const { status, asked, body, bytes, ms } = answer
  const [whole, setWhole] = useState(false)
  // A long answer is large to parse and lay out, and the countdown renders this again every second.
  const { data, lines } = useMemo(() => {
    const data = parse(body)
    return { data, lines: body ? (data === undefined ? body : JSON.stringify(data, null, 2)).split('\n') : [] }
  }, [body])
  const detail = (data as { detail?: unknown } | undefined)?.detail
  const cut = !whole && lines.length > SHOWN_LINES
  const json = lines.length > 0 && <JsonBody lines={lines} body={body} cut={cut} onShowAll={() => setWhole(true)} />
  const statusLine = <p className="status" role="status">
    <span className="code3" data-tone={status < 400 ? 'ok' : status === 401 || status === 403 ? 'bad' : 'warn'}>{status}</span>
    <b>{STATUS_NAMES[status] ?? ''}</b>
    <span className="t">{ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`} · {size(bytes)}</span>
  </p>
  const switchTo = (endpoint: Asked['endpoint']) => <button type="button" className="textbtn" onClick={() => onSwitch(endpoint)}>Switch to “{PAGE_NAMES[endpoint]}”</button>
  const refused = (title: string, rest?: ReactNode) => <>
    {statusLine}
    <p className="say" role="alert"><b>{title}</b> {rest}</p>
    {json}
  </>

  if (status === 200) {
    const summary = summarise(data, asked)
    if (!summary) return <>{statusLine}<p className="say" role="alert"><b>This is not what this address sends.</b> Check the server address.</p>{json}</>
    if (summary.empty) return <>
      {statusLine}
      <StateView kind="no-results" size="section" illustration={<SearchIllustration />} title="The call worked, and there are no policies" description={summary.empty} />
      {json}
    </>
    return <>
      {statusLine}
      <p className="say">
        {summary.text}{cut ? ` Showing the first ${SHOWN_LINES} lines so the page stays fast.` : ''}{' '}
        <Link to={`${asked.endpoint === 'all' ? '/help/api' : '/help/api/list'}#what-comes-back`}>What each field means</Link>
      </p>
      {json}
    </>
  }
  if (status === 304) return <>
    {statusLine}
    <StateView kind="done" size="section" title="Nothing changed since your last call" description="The server sent no body, so keep the copy you have." secondaryAction={{ label: 'Send without the ETag', onClick: onSendWithoutEtag }} />
  </>
  if (status === 401) return refused('The server did not accept this key.', 'It is mistyped, expired or revoked. Paste it again or create a new one.')
  if (status === 403 && detail === WRONG_SCOPE) {
    const other = asked.endpoint === 'all' ? 'list' : 'all'
    return refused('This key cannot read this address.', <>“{PAGE_NAMES[asked.endpoint]}” needs a {asked.endpoint === 'all' ? 'scanner' : 'regular'} key. {switchTo(other)}</>)
  }
  if (status === 403 && detail === WRONG_WORKSPACE) return refused('This key belongs to another workspace.', 'Check the workspace ID.')
  if (status === 413) return refused('Too many policies for one answer.', <>Read them in pages with a regular key. {switchTo('list')}</>)
  if (status === 422) return refused('One of the values is wrong.', fieldHint(detail))
  if (status === 429) {
    const over = secondsLeft === 0
    const reason = detail === TOO_MANY_BAD_KEYS ? 'This key was refused too many times.'
      : detail === BUSY ? 'The server is busy.'
      : 'This key used all its calls for this minute.'
    return <>
      {statusLine}
      {/* The heading keeps the first number: a screen reader hears the start and the end, not every second. */}
      <StateView
        kind="empty"
        size="section"
        illustration={<WaitingIllustration />}
        title={over ? 'You can send again' : `Wait ${counted(answer.retryAfter, 'second', 'seconds')}`}
        description={over ? 'The wait is over. Press Send.' : `${reason} Send turns back on when the time is up.`}
      />
    </>
  }
  if (status === 503) {
    const title = detail === BUSY ? 'The server is busy' : typeof detail === 'string' ? 'The server is in maintenance' : 'The server is unavailable'
    return <>
      {statusLine}
      <StateView kind="empty" size="section" illustration={<WaitingIllustration />} title={title} description={`Your key is fine. Try again in ${counted(answer.retryAfter, 'second', 'seconds')}.`} action={{ label: 'Try again', onClick: onRetry }} />
    </>
  }
  return refused(status < 500 ? 'The server refused the call.' : 'The server could not answer.', body ? 'What it said is below.' : undefined)
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

const size = (bytes: number) => bytes === 0 ? '0 KB' : bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

/** The answer in one sentence, or why it holds no policies. Null when it is not the expected shape. */
function summarise(data: unknown, asked: Asked): { text: string; empty?: string } | null {
  const answer = data as { policies?: { enabled?: boolean }[]; asOf?: string; items?: unknown[]; total?: number; offset?: number } | undefined
  if (asked.endpoint === 'all') {
    if (!Array.isArray(answer?.policies)) return null
    const inEffect = answer.policies.filter((policy) => policy?.enabled).length
    return {
      text: `${counted(answer.policies.length, 'policy', 'policies')} as of ${String(answer.asOf)}. ${inEffect.toLocaleString('en-US')} ${inEffect === 1 ? 'is' : 'are'} in effect.`,
      empty: answer.policies.length ? undefined : asked.enabledOnly
        ? 'No policy is in effect on this date. Turn off “Only policies in effect” to see the rest.'
        : 'This workspace has no active or inactive policies. Drafts and pending ones are never sent.',
    }
  }
  if (!Array.isArray(answer?.items)) return null
  const { items, total = 0, offset = 0 } = answer
  return {
    text: items.length
      ? `Showing ${(offset + 1).toLocaleString('en-US')}–${(offset + items.length).toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${asked.status} policies.`
      : `Nothing at this offset. There ${total === 1 ? 'is' : 'are'} ${counted(total, `${asked.status} policy`, `${asked.status} policies`)}.`,
    empty: total ? undefined : `This workspace has no ${asked.status} policies for these filters.`,
  }
}

function fieldHint(detail: unknown) {
  const field = Array.isArray(detail) ? String((detail[0] as { loc?: unknown[] })?.loc?.at(-1)) : ''
  if (field === 'on') return 'Check the date: use YYYY-MM-DD.'
  if (field === 'limit') return 'Check Limit: a number from 1 to 200.'
  if (field === 'offset') return 'Check Offset: 0 or a larger number.'
  return 'The reply below names it.'
}

/** The reply is text written by other people: it only ever reaches the page as React text. */
function JsonBody({ lines, body, cut, onShowAll }: { lines: string[]; body: string; cut: boolean; onShowAll: () => void }) {
  const code = useRef<HTMLElement>(null)

  const download = () => {
    const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }))
    Object.assign(document.createElement('a'), { href: url, download: 'policies.json' }).click()
    URL.revokeObjectURL(url)
  }

  return <div className="help-article try-code">
    <figure className="codebox">
      <figcaption>
        <span>Response body</span>
        <HelpCopy content={lines.join('\n')} label="the response body" selects={code} />
      </figcaption>
      <pre><code ref={code}>
        {lines.slice(0, SHOWN_LINES).map((line, index) => <JsonLine key={index} line={line} />)}
        {/* The rest is plain: colouring thousands of lines would stall the page. */}
        {!cut && lines.length > SHOWN_LINES && lines.slice(SHOWN_LINES).join('\n')}
      </code></pre>
      {lines.length > SHOWN_LINES && <div className="cut">
        {cut && <>
          <span>{SHOWN_LINES} of {lines.length.toLocaleString('en-US')} lines</span>
          <Button type="button" variant="link" className="textbtn" onClick={onShowAll}>Show all</Button>
        </>}
        <Button type="button" variant="link" className="textbtn" onClick={download}>Download .json</Button>
      </div>}
    </figure>
  </div>
}

function JsonLine({ line }: { line: string }) {
  const indent = line.length - line.trimStart().length
  // Strings, split out so names and values can be coloured apart.
  const parts = line.trimStart().split(/("(?:\\.|[^"\\])*")/)
  return <span className="ln" style={{ '--in': indent } as React.CSSProperties}>
    <span className="in">{' '.repeat(indent)}</span>
    {parts.map((part, index) => index % 2
      ? <span key={index} className={parts[index + 1]?.startsWith(':') ? 'k' : 's'}>{part}</span>
      : part)}
  </span>
}
