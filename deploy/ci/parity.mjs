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

// Remove these two transitions when KAN-86 lands. Never accept the old server values.
const transition = {
  GOTRUE_JWT_EXP: ['3600', '600'],
  GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD: ['false', 'true'],
}

export function authDifferences(cli, server) {
  return Object.keys(cli).filter(key => {
    if (!Object.hasOwn(transition, key)) return cli[key] !== server[key]
    const [before, target] = transition[key]
    return server[key] !== target || ![before, target].includes(cli[key])
  })
}
