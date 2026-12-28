import { Fragment, useRef, type ReactNode } from 'react'
import { HelpCopy } from './help-copy'

export function HelpCode({ label, file, raw, children }: { label: string; file?: string; raw: string; children?: ReactNode }) {
  const code = useRef<HTMLElement>(null)
  return <figure className="codebox">
    <figcaption>
      {file ? <b>{file}</b> : <span>{label}</span>}
      <HelpCopy content={raw} label={file ?? `the ${label} code`} selects={code} />
    </figcaption>
    <pre><code ref={code}>{children}</code></pre>
  </figure>
}

/** An example answer with its explanations beside it. Copy gives the answer alone. */
export function HelpExplained({ raw, children }: { raw: string; children?: ReactNode }) {
  const answer = useRef<HTMLDivElement>(null)
  return <div className="explained">
    <div className="explained-copy"><HelpCopy content={raw} label="the example answer" selects={answer} /></div>
    <div ref={answer}>{children}</div>
  </div>
}

/** One request as a line: the method and the whole address. */
export function HelpAddress({ method, url }: { method: string; url: string }) {
  const address = useRef<HTMLElement>(null)
  return <div className="addr">
    <span className="verb">{method}</span>
    <code ref={address}>{url.split(/(?<=\/)/).map((part, index) => <Fragment key={index}>{part}<wbr /></Fragment>)}</code>
    <HelpCopy content={url} label="the address" selects={address} selectionLabel="address" />
  </div>
}
