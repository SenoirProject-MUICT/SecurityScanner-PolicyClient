/** After a search result opens a section: scroll to its row, focus its control and flash it for 1.2 s. */
export function revealRow(rowId: string) {
  let tries = 0
  const timer = window.setInterval(() => {
    const row = document.getElementById(`settings-row-${rowId}`)
    if (!row && ++tries < 60) return
    window.clearInterval(timer)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    row.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href], select, textarea')?.focus({ preventScroll: true })
    row.classList.add('is-flash')
    window.setTimeout(() => row.classList.remove('is-flash'), 1200)
  }, 50)
}
