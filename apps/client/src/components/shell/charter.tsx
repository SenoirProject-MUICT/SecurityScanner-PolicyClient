import type { SetupStage } from '@/libs/shell-cards/use-setup-guide'

/**
 * The setup guide's picture: a policy page that fills in. What is missing is a softly pulsing
 * dashed line; finished parts are solid, and the last step brings the green stamp. Decorative:
 * the card's words carry the same news.
 */
export function Charter({ stage, width = 40, play = false }: { stage: SetupStage; width?: number; play?: boolean }) {
  const height = Math.round(width * 56 / 48)
  return <svg className={`charter${play ? ' is-playing' : ''}`} width={width} height={height} viewBox="0 0 48 56" aria-hidden="true" focusable="false">
    <path className="pg" d="M9 4h22l9 9v37a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
    <path className="fold" d="M31 4v9h9" />
    <path className="title" d="M13 15h11" />
    <path className={stage === 'policy' ? 'next' : 'ln'} d="M13 24h20M13 29.5h15M13 35h18" />
    {stage === 'done'
      ? <>
        <path className="sig-a draw" d="M11.5 46.5c1.4-3.4 2.8-3.8 3.6-.6.6 2.4 2-.2 3-1.8.8-1.2 1.6 1.6 3 .6" />
        <path className="sig-b draw" d="M23.5 46.5c1-2.8 2.2-3.2 2.8-.4.4 1.8 1.6-.6 2.6-1.6.7-.7 1.3 1.4 2.6.8" />
        <g className="stamp"><circle className="st-o" cx="37" cy="43" r="8.2" /><circle className="st-i" cx="37" cy="43" r="5.6" /><path className="st-c" d="M34 43.2l2 2 3.8-4" /></g>
        <g>
          <rect className="cf cf-a" x="42.5" y="4" width="5" height="5" rx="1" transform="rotate(45 45 6.5)" />
          <circle className="cf cf-r" cx="2.5" cy="16" r="2" />
          <circle className="cf cf-b" cx="46" cy="27" r="1.7" />
          <circle className="cf cf-v" cx="3" cy="40" r="1.6" />
          <circle className="cf cf-a" cx="20" cy="-1" r="1.4" />
        </g>
      </>
      : <path className={stage === 'team' ? 'next' : 'later'} d="M12 47h24" />}
  </svg>
}
