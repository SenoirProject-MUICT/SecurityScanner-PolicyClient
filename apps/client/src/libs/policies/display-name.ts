/** Capitalize the first non-whitespace character for policy name display. */
export function formatPolicyDisplayName(name: string): string {
  return name.replace(/^\s*\S/u, (prefix) => prefix.toUpperCase())
}
