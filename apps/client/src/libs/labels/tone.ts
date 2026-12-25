import type { LabelColor } from './types'

const tones = ['sage', 'blue', 'violet', 'amber', 'rose', 'teal'] as const

/** The colour a label gets everywhere, derived from its name. */
export function labelTone(label: string) {
  const hash = [...label.toLocaleLowerCase()].reduce((value, character) => (value * 31 + character.charCodeAt(0)) >>> 0, 0)
  return tones[hash % tones.length]
}

// The colour families the name formula uses, under the names the server stores them by.
const TONE_COLOR = { sage: 'green', violet: 'purple', blue: 'blue', amber: 'amber', rose: 'rose', teal: 'teal' } as const

/** The colour a label shows: the stored one, or without one the colour its name gives. */
export function labelColor(name: string, stored?: LabelColor): LabelColor {
  return stored ?? TONE_COLOR[labelTone(name)]
}
