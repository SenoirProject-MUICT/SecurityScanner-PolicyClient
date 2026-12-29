import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { readVersion } from '../../scripts/version.mjs'
import { helpPagesPlugin } from './help-pages-plugin.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const { version, label } = readVersion(path.resolve(__dirname, '../..'), process.env.POLICYDESK_APP_VERSION)

/** The public help pages are not for search engines. The app adds a robots meta too; this covers crawlers that run no script. */
function helpNoIndex(): Plugin {
  const mark: Connect.NextHandleFunction = (request, response, next) => {
    if (/^\/help(?:[/?]|$)/.test(request.url ?? '')) response.setHeader('X-Robots-Tag', 'noindex')
    next()
  }
  return {
    name: 'help-noindex',
    configureServer: (server) => { server.middlewares.use(mark) },
    configurePreviewServer: (server) => { server.middlewares.use(mark) },
  }
}

/** Other websites must not be able to show Zentra in a frame (clickjacking). Set as headers: a meta tag cannot do this. */
const framingHeaders = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
}

/**
 * `pnpm start --lan` with the local database: Supabase answers this computer only, so the web client passes
 * picture files on to it. The pattern is the whole request: no other bucket, path, query or "..".
 */
const picturesFrom = process.env.POLICYDESK_LAN_PICTURES_FROM
/** Phones only read pictures: anything that could write is answered with 404 here. */
const readOnly = (request: Connect.IncomingMessage) => (request.method === 'GET' || request.method === 'HEAD' ? undefined : false)
const pictureProxy = picturesFrom
  ? { '^/storage/v1/object/public/(avatars|workspace-banners)/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+\\.(png|jpe?g|webp)$': { target: picturesFrom, bypass: readOnly } }
  : undefined

// https://vite.dev/config/
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version), __APP_BUILD_LABEL__: JSON.stringify(label) },
  // The dev server (pnpm dev, pnpm start) and vite preview (pnpm start --lan, the test servers) both serve the app.
  server: { headers: framingHeaders },
  preview: { headers: framingHeaders, proxy: pictureProxy },
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    helpNoIndex(),
    // HELP_TEST_PAGES_DIR adds the test pages; a normal build reads docs/help and docs/help-th.
    helpPagesPlugin({ root: path.join(__dirname, '../..'), testDir: process.env.HELP_TEST_PAGES_DIR }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
