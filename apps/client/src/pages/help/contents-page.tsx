import { Link } from 'react-router'
import { helpTopics } from 'virtual:help-pages'
import { fillPage } from './fill-page'
import { serverAddress } from './server-address'

/** Every page with its introduction, for when there is more than one topic to choose from. */
export function HelpContentsPage() {
  const server = serverAddress()

  return <div className="help-contents">
    <h1>Help</h1>
    {helpTopics.map((topic) => <section key={topic.slug}>
      <h2>{topic.name}</h2>
      <ul>
        {topic.pages.map(({ route, title, intro }) => <li key={route}>
          <Link to={route}>{title}</Link>
          {intro && <p>{fillPage({ type: 'text', value: intro }, server, []).value}</p>}
        </li>)}
      </ul>
    </section>)}
  </div>
}
