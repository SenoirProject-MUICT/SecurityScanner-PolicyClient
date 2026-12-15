/** GitHub's login rule: 1 to 39 letters, digits and single hyphens, never starting or ending with one. */
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/

export function organizationError(value: string): string | null {
  const name = value.trim()
  if (!name) return 'Enter the organization’s GitHub name.'
  return GITHUB_LOGIN_PATTERN.test(name) ? null : 'Use the organization’s GitHub name, like acme-security.'
}

