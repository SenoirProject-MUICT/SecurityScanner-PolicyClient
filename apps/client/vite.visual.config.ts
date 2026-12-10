import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig } from 'vite'
import base from './vite.config'

// Build used only by the visual tests: the app in mock mode plus the component gallery.
// The normal build never includes visual.html.
export default mergeConfig(base, defineConfig({
  // The real values change with every commit and release, which would change the screenshots.
  define: { __APP_VERSION__: JSON.stringify('1.2.0'), __APP_BUILD_LABEL__: JSON.stringify('v1.2.0') },
  build: {
    outDir: 'node_modules/.visual-dist',
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL('./index.html', import.meta.url)),
        visual: fileURLToPath(new URL('./visual.html', import.meta.url)),
      },
    },
  },
}))
