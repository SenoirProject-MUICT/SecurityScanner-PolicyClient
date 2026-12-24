import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function WaitingIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="34" ry="4" />
      <path className="ink fill-paper" d="M42 14h28l14 14v50a4 4 0 0 1-4 4H42a4 4 0 0 1-4-4V18a4 4 0 0 1 4-4z" />
      <path className="ink" d="M70 14v10a4 4 0 0 0 4 4h10" />
      <path className="ink" d="M47 42h24M47 51h28M47 60h16" />
      <circle className="ink fill-amber" cx="86" cy="74" r="13" />
      <path className="ink fill-paper" d="M81 67h10l-5 7 5 7H81l5-7z" style={{ strokeWidth: 2 }} />
      <rect className="c-amber" x="96" y="10" width="9" height="9" rx="1.5" transform="rotate(45 100.5 14.5)" />
      <circle className="c-violet" cx="20" cy="26" r="4" />
      <circle className="c-blue" cx="108" cy="40" r="2.5" />
      <circle className="c-rose" cx="14" cy="60" r="2.2" />
      <circle className="c-green" cx="30" cy="12" r="2" />
    </IllustrationFrame>
  )
}
