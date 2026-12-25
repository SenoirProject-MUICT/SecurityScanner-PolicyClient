import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function LogbookIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="34" ry="3.5" />
      <rect className="ink fill-green" x="24" y="24" width="72" height="56" rx="4" />
      <path className="ink fill-paper" d="M31 20c11-2 21 0 29 6v48c-8-5-18-7-29-5z" />
      <path className="ink fill-paper" d="M89 20c-11-2-21 0-29 6v48c8-5 18-7 29-5z" />
      <path className="ink" d="M38 34l14 2M38 44l14 2M38 54l9 1.5" />
      <path className="ink fill-softamber" d="M85 27l7 6-20 27-9 4 2-10z" />
      <path className="ink" d="M65 54l7 6" />
      <rect className="c-amber" x="94" y="7" width="8" height="8" rx="1.5" transform="rotate(45 98 11)" />
      <circle className="c-violet" cx="16" cy="18" r="3.5" />
      <circle className="c-green" cx="44" cy="10" r="2" />
      <circle className="c-blue" cx="105" cy="46" r="2.5" />
      <circle className="c-rose" cx="14" cy="56" r="2" />
    </IllustrationFrame>
  )
}
