import { IllustrationFrame, type IllustrationProps } from '@/components/illustrations/illustration-frame'

export function AnnouncementIllustration(props: IllustrationProps) {
  return <IllustrationFrame {...props}>
    <ellipse className="shadow" cx="56" cy="90" rx="34" ry="4" />
    <path className="ink fill-soft" d="M40 56l5 21a4 4 0 0 0 4 3h5a3 3 0 0 0 3-4l-5-16z" />
    <path className="ink fill-paper" d="M36 38h-8a10 10 0 0 0 0 20h8z" />
    <path className="ink fill-green" d="M36 38L78 20v56L36 58z" />
    <ellipse className="ink fill-paper" cx="78" cy="48" rx="7" ry="28" />
    <path className="white" d="M46 42l20-9" style={{ strokeWidth: 2.5, opacity: 0.85 }} />
    <path className="ink" d="M95 36c5 7 5 17 0 24M104 28c9 12 9 28 0 40" />
    <rect className="c-amber" x="92" y="6" width="9" height="9" rx="1.5" transform="rotate(45 96.5 10.5)" />
    <circle className="c-violet" cx="18" cy="24" r="4" />
    <circle className="c-blue" cx="112" cy="82" r="2.5" />
    <circle className="c-rose" cx="12" cy="70" r="2.2" />
    <circle className="c-green" cx="42" cy="12" r="2" />
  </IllustrationFrame>
}
