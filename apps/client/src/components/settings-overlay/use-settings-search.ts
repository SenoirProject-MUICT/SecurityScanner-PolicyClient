import { useState } from 'react'
import { searchSettings } from './settings-search'

export function useSettingsSearch() {
  const [query, setQuery] = useState('')
  return { query, setQuery, results: searchSettings(query) }
}
