// Where the menu of the help site leads. The topics and pages themselves come from docs/help.

export type HelpMenuPage = {
  route: string
  title: string
  /** The short name used in the menu and in Previous and Next. */
  menu: string
  intro: string
  load: () => Promise<{ default: import('./help-article').HelpPage }>
}
export type HelpTopic = { slug: string; name: string; pages: HelpMenuPage[] }

export const topicOf = (topics: HelpTopic[], pathname: string) =>
  topics.find(({ slug }) => pathname === `/help/${slug}` || pathname.startsWith(`/help/${slug}/`))

/** The pages before and after this one in its topic. */
export function neighbours(topics: HelpTopic[], route: string) {
  const pages = topicOf(topics, route)?.pages ?? []
  const at = pages.findIndex((page) => page.route === route)
  return at < 0 ? {} : { previous: pages[at - 1], next: pages[at + 1] }
}

/** Where /help goes: to the only topic, or nowhere when the contents page has a choice to offer. */
export const helpHome = (topics: HelpTopic[]) => topics.length === 1 ? topics[0].pages[0].route : null

/** The heading an address names, decoded so that any alphabet works; null when it cannot be decoded. */
export function sectionId(hash: string) {
  try {
    return decodeURIComponent(hash.slice(1))
  } catch {
    return null
  }
}
