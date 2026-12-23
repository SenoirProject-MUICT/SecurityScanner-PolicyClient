/** Every help topic and its pages, as plain data so it can later be generated from files. */
export type HelpTopic = { label: string; path: string; pages: { label: string; to: string }[] }

export const HELP_TOPICS: HelpTopic[] = [
  { label: 'API', path: '/help/api', pages: [{ label: 'Guide', to: '/help/api' }] },
]
