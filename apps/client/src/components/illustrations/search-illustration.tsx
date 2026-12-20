import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function SearchIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="62" cy="90" rx="34" ry="4" />
      <path className="ink" d="M74 60l18 18" style={{ strokeWidth: 8 }} />
      <circle className="ink fill-soft" cx="54" cy="42" r="24" />
      <path className="ink" d="M44 40h20M44 49h12" />
      <path className="white" d="M38 30a18 18 0 0 1 10-8" />
      <rect className="c-amber" x="96" y="10" width="9" height="9" rx="1.5" transform="rotate(45 100.5 14.5)" />
      <circle className="c-violet" cx="20" cy="26" r="4" />
      <circle className="c-blue" cx="108" cy="40" r="2.5" />
      <circle className="c-rose" cx="14" cy="60" r="2.2" />
      <circle className="c-green" cx="30" cy="12" r="2" />
    </IllustrationFrame>
  )
}
