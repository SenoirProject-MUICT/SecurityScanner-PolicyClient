import type { ReactNode } from 'react'

/** Empty, error and placeholder states: a heading, one sentence and at most one action. No icons, no boxes. */
export function PlainState({ title, body, action, role }: { title: string; body: ReactNode; action?: ReactNode; role?: 'status' | 'alert' }) {
  return <div className="so-plain" role={role}>
    <h3>{title}</h3>
    <p>{body}</p>
    {action}
  </div>
}
