// A runner exit leaves the app available. An intentional app shutdown still drains every child.
export function superviseChildren(children, jobs, { stopChild, onStop, onClose, warn = console.warn }) {
  let stopping = false
  let running = children.length
  let jobsError

  function stop(code) {
    if (stopping) return
    stopping = true
    onStop(code)
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null && child.pid) stopChild(child)
    }
  }

  for (const child of children) {
    child.on('error', (error) => {
      if (child === jobs) jobsError = error.code || error.name
      else {
        console.error(error.message)
        stop(1)
      }
    })
    child.on('close', (code, signal) => {
      if (child !== jobs) stop(1)
      else if (!stopping) {
        const reason = jobsError || signal || `exit code ${code}`
        warn(`Scheduled jobs runner stopped (${reason}). The application is still running. Restart it to resume scheduled jobs.`)
      }
      running -= 1
      if (running === 0) onClose()
    })
  }

  return { stop, get stopping() { return stopping } }
}
