import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function CaughtUpIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="ink fill-paper" cx="58" cy="82" rx="34" ry="6" />
      <path className="ink" d="M78 52h4a9 9 0 0 1 0 18h-6" />
      <path className="ink fill-green" d="M36 44h42v16c0 12-9 20-21 20s-21-8-21-20z" />
      <path className="white" d="M42 56h30" style={{ strokeWidth: 2.5, opacity: 0.85 }} />
      <path className="muted" d="M46 34c-4-5 4-7 0-12M57 32c-4-5 4-7 0-12M68 34c-4-5 4-7 0-12" />
      <rect className="c-amber" x="96" y="10" width="9" height="9" rx="1.5" transform="rotate(45 100.5 14.5)" />
      <circle className="c-violet" cx="20" cy="26" r="4" />
      <circle className="c-blue" cx="108" cy="40" r="2.5" />
      <circle className="c-rose" cx="14" cy="60" r="2.2" />
      <circle className="c-green" cx="30" cy="12" r="2" />
    </IllustrationFrame>
  )
}
