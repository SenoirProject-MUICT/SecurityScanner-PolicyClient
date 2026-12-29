/** Built from docs/help by help-pages-plugin.ts. */
declare module 'virtual:help-pages' {
  export const helpTopics: import('./help-menu').HelpTopic[]
}

/** Built from docs/help with docs/help-th over it, loaded only when Thai is active. */
declare module 'virtual:help-pages/th' {
  export const helpTopics: import('./help-menu').HelpTopic[]
}
