// Keep the raw grants and policy expressions out of the public test report.
export function rightsDifferences(cli, server) {
  const counts = new Map()
  const sets = [cli, server].map(rows => new Set(rows.map(row => JSON.stringify(row))))
  for (const [index, rows] of sets.entries()) {
    for (const row of rows) {
      if (sets[1 - index].has(row)) continue
      const [kind, schema] = JSON.parse(row)
      const key = kind + ' ' + schema
      if (!counts.has(key)) counts.set(key, [0, 0])
      counts.get(key)[index]++
    }
  }
  return [...counts].map(([key, [left, right]]) =>
    key + ': ' + left + ' CLI only, ' + right + ' server only').sort()
}

export function authDifferences(cli, server) {
  return Object.keys(cli).filter(key => {
    // Local development uses the CLI default. The server always issues ten-minute tokens.
    if (key === 'GOTRUE_JWT_EXP') return server[key] !== '600' || !['3600', '600'].includes(cli[key])
    if (key === 'GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD' && server[key] !== 'true') return true
    return cli[key] !== server[key]
  })
}
