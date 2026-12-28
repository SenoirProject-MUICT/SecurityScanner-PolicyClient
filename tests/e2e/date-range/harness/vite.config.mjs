import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const clientRoot = path.resolve(__dirname, '../../../../apps/client')
const clientModules = path.resolve(clientRoot, 'node_modules')
const clientRequire = createRequire(path.join(clientRoot, 'package.json'))
const react = (await import(new URL(`file://${clientRequire.resolve('@vitejs/plugin-react')}`).href)).default
const tailwindcss = (await import(new URL(`file://${clientRequire.resolve('@tailwindcss/vite')}`).href)).default

export default {
  root: __dirname,
  cacheDir: process.env.ZENTRA_DR_CACHE_DIR || undefined,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(clientRoot, 'src'),
      'react/jsx-runtime': path.resolve(clientModules, 'react/jsx-runtime.js'),
      'react/jsx-dev-runtime': path.resolve(clientModules, 'react/jsx-dev-runtime.js'),
      react: path.resolve(clientModules, 'react'),
      'react-dom/client': path.resolve(clientModules, 'react-dom/client.js'),
      'react-dom': path.resolve(clientModules, 'react-dom'),
      'react-router': path.resolve(clientModules, 'react-router'),
      'next-themes': path.resolve(clientModules, 'next-themes'),
    },
  },
  server: {
    fs: {
      allow: [path.resolve(__dirname, '../../../..')],
    },
  },
}
