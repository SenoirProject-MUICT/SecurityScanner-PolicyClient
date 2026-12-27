export const RELEASE_TAG: RegExp
export function compareReleaseTags(a: string, b: string): number
export function readVersion(root: string, suppliedVersion?: string): { version: string; label: string }
