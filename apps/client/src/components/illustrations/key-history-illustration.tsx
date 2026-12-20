import { IllustrationFrame, type IllustrationProps } from './illustration-frame'

export function KeyHistoryIllustration(props: IllustrationProps) {
  return (
    <IllustrationFrame {...props}>
      <ellipse className="shadow" cx="60" cy="90" rx="34" ry="4" />
      <path className="ink fill-soft" d="M44 46h40l6 6-6 6h-6l-4-4-4 4-4-4-4 4H44z" />
      <circle className="ink fill-soft" cx="34" cy="52" r="16" />
      <circle className="ink fill-paper" cx="29" cy="52" r="5" />
      <circle className="ink fill-paper" cx="88" cy="28" r="14" />
      <path className="ink" d="M88 21v7l5 3" />
      <circle className="c-amber" cx="16" cy="22" r="3.5" />
      <circle className="c-rose" cx="110" cy="58" r="2.4" />
    </IllustrationFrame>
  )
}
