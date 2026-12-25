import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

/** Two tags on a string. */
export function LabelsIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="36" ry="4" />
      <g transform="rotate(-16 60 50)">
        <path className="ink fill-amber" d="M30 30h34l18 17-18 17H30a4 4 0 0 1-4-4V34a4 4 0 0 1 4-4z" />
      </g>
      <g transform="rotate(10 60 56)">
        <path className="ink fill-paper" d="M34 40h38l20 18-20 18H34a4 4 0 0 1-4-4V44a4 4 0 0 1 4-4z" />
        <circle className="ink fill-blue" cx="77" cy="58" r="4.5" />
        <path className="ink" d="M40 53h22M40 63h14" />
      </g>
      <path className="ink" d="M84 62c10-2 14-12 24-9" />
      <rect className="c-amber" x="96" y="10" width="9" height="9" rx="1.5" transform="rotate(45 100.5 14.5)" />
      <circle className="c-violet" cx="18" cy="24" r="4" />
      <circle className="c-blue" cx="110" cy="42" r="2.5" />
      <circle className="c-rose" cx="10" cy="58" r="2.2" />
      <circle className="c-green" cx="34" cy="8" r="2" />
    </IllustrationFrame>
  )
}
