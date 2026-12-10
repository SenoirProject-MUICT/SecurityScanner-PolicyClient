const tones = ['sage', 'blue', 'violet', 'amber', 'rose', 'teal'] as const

/** The colour a label gets everywhere, derived from its name. */
export function labelTone(label: string) {
  const hash = [...label.toLocaleLowerCase()].reduce((value, character) => (value * 31 + character.charCodeAt(0)) >>> 0, 0)
  return tones[hash % tones.length]
}
