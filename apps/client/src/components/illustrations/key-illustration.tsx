import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function KeyIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="38" ry="4" />
      <path className="ink fill-amber" d="M50 40h44l6 6-6 6h-6l-4-4-4 4-4-4-4 4H50z" />
      <circle className="ink fill-amber" cx="38" cy="46" r="20" />
      <circle className="ink fill-paper" cx="32" cy="46" r="6" />
      <circle className="ink fill-green" cx="86" cy="74" r="13" />
      <path className="white" d="M86 68v12M80 74h12" />
      <rect className="c-violet" x="96" y="12" width="9" height="9" rx="1.5" transform="rotate(45 100.5 16.5)" />
      <circle className="c-blue" cx="18" cy="16" r="4" />
      <circle className="c-rose" cx="108" cy="44" r="2.5" />
      <circle className="c-amber" cx="14" cy="76" r="2.2" />
      <circle className="c-green" cx="64" cy="14" r="2" />
    </IllustrationFrame>
  )
}
