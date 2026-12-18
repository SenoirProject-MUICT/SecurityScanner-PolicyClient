import { useState } from 'react'
import { SECTIONS, type SectionDef } from './sections'
import { searchSettings } from './settings-search'

export function useSettingsSearch(sections: SectionDef[] = SECTIONS) {
  const [query, setQuery] = useState('')
  return { query, setQuery, results: searchSettings(query, sections) }
}
