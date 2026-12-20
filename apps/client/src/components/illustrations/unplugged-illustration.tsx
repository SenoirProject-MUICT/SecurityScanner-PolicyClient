import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function UnpluggedIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="38" ry="4" />
      <path className="ink" d="M6 70c14 0 18-14 28-14" />
      <rect className="ink fill-blue" x="32" y="46" width="20" height="20" rx="4" />
      <path className="ink" d="M52 51h8M52 61h8" style={{ strokeWidth: 3 }} />
      <rect className="ink fill-paper" x="76" y="42" width="28" height="28" rx="7" />
      <path className="ink" d="M86 51v4M94 51v4M86 61h8" />
      <path className="ink" d="M104 56h10" />
      <path
        d="M67 40l-4 8h6l-4 8"
        fill="none"
        stroke="var(--illo-amber)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect className="c-amber" x="96" y="10" width="9" height="9" rx="1.5" transform="rotate(45 100.5 14.5)" />
      <circle className="c-violet" cx="22" cy="26" r="4" />
      <circle className="c-rose" cx="60" cy="18" r="2.4" />
    </IllustrationFrame>
  )
}
