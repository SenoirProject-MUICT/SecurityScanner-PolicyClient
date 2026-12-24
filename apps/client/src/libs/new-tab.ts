/** For a link that leaves the current page as it is: it opens a new tab, and its name says so. */
export const newTabProps = (label: string) => ({ target: '_blank', rel: 'noopener', 'aria-label': `${label} (opens in a new tab)` })
