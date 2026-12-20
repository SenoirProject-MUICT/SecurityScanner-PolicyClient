import type { ComponentType } from 'react'
import { actionStories } from './actions'
import { formStories } from './forms'
import { displayStories } from './display'
import { overlayStories } from './overlays'
import { navigationStories } from './navigation'
import { compositeStories } from './composites'
import { StateViewStoryPage } from './state-view'

/** Story name → component. Each name needs a matching entry in tests/visual/components/primitives.visual.spec.ts. */
export const stories: Record<string, ComponentType> = {
  ...actionStories,
  ...formStories,
  ...displayStories,
  ...overlayStories,
  ...navigationStories,
  ...compositeStories,
  'state-view': StateViewStoryPage,
}
