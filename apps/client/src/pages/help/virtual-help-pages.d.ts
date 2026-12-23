/** Built from docs/help by help-pages-plugin.ts. */
declare module 'virtual:help-pages' {
  export const helpPages: {
    route: string
    title: string
    menu: string
    load: () => Promise<{ default: import('./help-article').HelpPage }>
  }[]
}
