import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function LostPageIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="34" ry="4" />
      <g transform="rotate(8 60 48)">
        <path className="ink fill-paper" d="M42 14h28l14 14v50a4 4 0 0 1-4 4H42a4 4 0 0 1-4-4V18a4 4 0 0 1 4-4z" />
        <path className="ink" d="M70 14v10a4 4 0 0 0 4 4h10" />
        <path className="ink" d="M54 44a7 7 0 1 1 9.5 6.5c-2 .9-3 2.4-3 4.5v1.5" style={{ strokeWidth: 3 }} />
        <circle cx="60.5" cy="64" r="2.2" fill="var(--text-primary)" />
      </g>
      <circle className="ink fill-rose" cx="30" cy="70" r="9" />
      <path className="white" d="M27 67l6 6M33 67l-6 6" style={{ strokeWidth: 2.5 }} />
      <rect className="c-amber" x="96" y="10" width="9" height="9" rx="1.5" transform="rotate(45 100.5 14.5)" />
      <circle className="c-violet" cx="20" cy="26" r="4" />
      <circle className="c-blue" cx="108" cy="40" r="2.5" />
      <circle className="c-rose" cx="14" cy="60" r="2.2" />
      <circle className="c-green" cx="30" cy="12" r="2" />
    </IllustrationFrame>
  )
}
