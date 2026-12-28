import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const buildLockDir = path.join(os.tmpdir(), 'zentra-date-range-build.lock')

const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}

async function withBuildLock<T>(run: () => T): Promise<T> {
  const deadline = Date.now() + 60_000
  while (true) {
    try {
      mkdirSync(buildLockDir)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      try {
        if (Date.now() - statSync(buildLockDir).mtimeMs > 60_000) {
          rmSync(buildLockDir, { recursive: true, force: true })
          continue
        }
      } catch {
        continue
      }
      if (Date.now() > deadline) throw new Error('Timed out waiting for date-range harness build lock.')
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  try {
    return run()
  } finally {
    rmSync(buildLockDir, { recursive: true, force: true })
  }
}

export type HarnessServer = {
  url: string
  close: () => Promise<void>
}

/**
 * Builds an isolated test harness (the date-range one unless another folder is given) into a temp directory and serves it over HTTP.
 * Keeps the product build and router free of any hidden page.
 */
export async function startHarnessServer(harnessDir = path.join(__dirname, 'harness')): Promise<HarnessServer> {
  const configPath = path.join(harnessDir, 'vite.config.mjs')
  const repoRoot = path.resolve(__dirname, '../../..')
  const viteBin = path.join(repoRoot, 'apps/client/node_modules/vite/bin/vite.js')
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'zentra-date-range-'))
  const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'zentra-date-range-cache-'))
  try {
    await withBuildLock(() => {
      execFileSync(
        process.execPath,
        [viteBin, 'build', '--config', configPath, '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'],
        {
          stdio: 'pipe',
          cwd: path.join(repoRoot, 'apps/client'),
          env: { ...process.env, ZENTRA_DR_CACHE_DIR: cacheDir },
        },
      )
    })
  } catch (error) {
    rmSync(outDir, { recursive: true, force: true })
    throw error
  } finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const rel = reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname.replace(/^\/+/, '')
    const candidate = path.join(outDir, rel)
    const file = candidate.startsWith(outDir) && existsSync(candidate) && !rel.endsWith('/')
      ? candidate
      : path.join(outDir, 'index.html')
    const ext = path.extname(file)
    res.setHeader('Content-Type', mimeTypes[ext] ?? 'application/octet-stream')
    res.end(readFileSync(file))
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    rmSync(outDir, { recursive: true, force: true })
    throw new Error('Could not bind harness server port.')
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(outDir, { recursive: true, force: true })
    },
  }
}
