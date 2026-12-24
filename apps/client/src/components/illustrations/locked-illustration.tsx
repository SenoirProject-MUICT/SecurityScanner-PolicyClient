import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function LockedIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="34" ry="4" />
      <path className="ink" d="M44 44V32a16 16 0 0 1 32 0v12" />
      <rect className="ink fill-paper" x="34" y="42" width="52" height="38" rx="8" />
      <rect className="ink fill-softamber" x="40" y="48" width="40" height="26" rx="4" />
      <circle className="ink fill-violet" cx="60" cy="59" r="5" />
      <path className="ink" d="M60 64v5" style={{ strokeWidth: 3 }} />
      <rect className="c-amber" x="96" y="10" width="9" height="9" rx="1.5" transform="rotate(45 100.5 14.5)" />
      <circle className="c-violet" cx="20" cy="26" r="4" />
      <circle className="c-blue" cx="108" cy="44" r="2.5" />
      <circle className="c-rose" cx="16" cy="62" r="2.2" />
      <circle className="c-green" cx="30" cy="12" r="2" />
    </IllustrationFrame>
  )
}
