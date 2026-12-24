import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

/** A policy document linked to a pull request. */
export function ConnectIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="40" ry="4" />
      <path className="ink fill-paper" d="M22 24h22l10 10v40a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4V28a4 4 0 0 1 4-4z" />
      <path className="ink" d="M44 24v7a3 3 0 0 0 3 3h7" />
      <path className="ink" d="M25 46h18M25 54h22M25 62h12" />
      <path className="ink" d="M54 60c11 0 9-14 19-14" />
      <circle className="ink fill-green" cx="88" cy="46" r="15" />
      <circle className="white" cx="83" cy="39.5" r="2.4" style={{ strokeWidth: 2 }} />
      <circle className="white" cx="83" cy="53" r="2.4" style={{ strokeWidth: 2 }} />
      <circle className="white" cx="94" cy="53" r="2.4" style={{ strokeWidth: 2 }} />
      <path className="white" d="M83 42v8.5M94 50.5V46a3.5 3.5 0 0 0-3.5-3.5H88" style={{ strokeWidth: 2 }} />
      <rect className="c-amber" x="98" y="8" width="9" height="9" rx="1.5" transform="rotate(45 102.5 12.5)" />
      <circle className="c-violet" cx="14" cy="22" r="4" />
      <circle className="c-blue" cx="110" cy="74" r="2.5" />
      <circle className="c-rose" cx="62" cy="12" r="2.2" />
    </IllustrationFrame>
  )
}
