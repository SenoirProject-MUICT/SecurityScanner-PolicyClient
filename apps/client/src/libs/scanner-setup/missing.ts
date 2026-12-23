/** What still has to be filled in before there are files to preview. */
export type MissingChoice = {
  title: string
  description: string
  /** A folder being typed keeps the last files on screen; an empty list does not. */
  keepFiles: boolean
}

export function missingChoice(skills: string[], knowledge: string[], invalid: boolean, version: string | null): MissingChoice | null {
  const noSkills = !skills.some(Boolean)
  const noKnowledge = !knowledge.some(Boolean)
  if (noSkills || noKnowledge) {
    const what = noSkills && noKnowledge ? 'a skill folder and a knowledge folder' : noSkills ? 'a skill folder' : 'a knowledge folder'
    return { title: `Add ${what} to see the files`, description: 'The scanner needs at least one skill folder and one knowledge folder.', keepFiles: false }
  }
  if (invalid) return { title: 'Fix the folder marked in the list to see the files', description: 'The files are written from the folders you choose.', keepFiles: true }
  if (version === null) return { title: 'No scanner version is available', description: 'There is nothing to pin the workflow to yet. Try again later.', keepFiles: false }
  return null
}
