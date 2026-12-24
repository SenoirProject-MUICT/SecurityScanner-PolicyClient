import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function OfflineIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="36" ry="4" />
      <path
        className="ink fill-paper"
        d="M36 68h48a14 14 0 0 0 2-27.8A20 20 0 0 0 47.4 36 16 16 0 0 0 36 68z"
      />
      <path className="ink" d="M46 53a18 18 0 0 1 26 0" />
      <path className="ink" d="M52 59a9 9 0 0 1 14 0" />
      <circle cx="59" cy="64" r="2.2" fill="var(--text-primary)" />
      <circle className="ink fill-rose" cx="84" cy="66" r="10" />
      <path className="white" d="M80 62l8 8M88 62l-8 8" style={{ strokeWidth: 2.5 }} />
      <rect className="c-amber" x="96" y="12" width="9" height="9" rx="1.5" transform="rotate(45 100.5 16.5)" />
      <circle className="c-violet" cx="20" cy="28" r="4" />
      <circle className="c-blue" cx="108" cy="42" r="2.5" />
      <circle className="c-rose" cx="16" cy="62" r="2.2" />
      <circle className="c-green" cx="30" cy="14" r="2" />
    </IllustrationFrame>
  )
}
