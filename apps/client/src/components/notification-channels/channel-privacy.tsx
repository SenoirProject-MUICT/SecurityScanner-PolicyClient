import { CircleCheck, CircleX } from 'lucide-react'

const SENT = [
  'What happened',
  'Names, if switched on',
  'A link that needs a Zentra account',
] as const

const NEVER_SENT = [
  'Policy text',
  'Code and file names',
  'Findings and evidence',
  'Emails and secrets',
] as const

export function ChannelPrivacySummary() {
  return (
    <div className="nc-privacy">
      <div className="nc-privacy-grid">
        <div>
          <h4>Sent</h4>
          <ul className="nc-leaves">
            {SENT.map((item) => (
              <li key={item}>
                <span className="nc-status is-ok">
                  <CircleCheck aria-hidden="true" />
                  <span>{item}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h4>Never sent</h4>
          <ul className="nc-leaves">
            {NEVER_SENT.map((item) => (
              <li key={item}>
                <span className="nc-status is-no">
                  <CircleX aria-hidden="true" />
                  <span>{item}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <p className="nc-foot-note">
        Everyone in the channel can read it, guests too. Zentra can’t take a message back.
      </p>
    </div>
  )
}
