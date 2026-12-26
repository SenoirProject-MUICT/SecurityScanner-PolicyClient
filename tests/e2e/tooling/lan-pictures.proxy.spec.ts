import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { stopProcessGroup } from '../../../scripts/process-group.ts'

const client = path.resolve(__dirname, '../../../apps/client')

/** Sends the path exactly as written: fetch would resolve ".." before it left this process. */
function rawGet(port: number, requestPath: string) {
  return new Promise<string>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: requestPath }, (response) => {
      let body = ''
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => resolve(body))
    }).on('error', reject)
  })
}

const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

// With --lan, Supabase answers this computer only, so the web client hands pictures on to phones.
test('@regression the LAN web client passes on picture files and nothing else of the database', async () => {
  test.skip(test.info().project.name !== 'mock', 'The launcher tooling runs on the mock project only.')
  const reached: string[] = []
  const storage = http.createServer((request, response) => {
    reached.push(request.url ?? '')
    response.end('from-storage')
  })
  const site = mkdtempSync(path.join(os.tmpdir(), 'lan-pictures-'))
  writeFileSync(path.join(site, 'index.html'), 'the web client')
  const storagePort = await listen(storage)
  const spare = http.createServer()
  const port = await listen(spare)
  await new Promise((resolve) => spare.close(resolve))
  const preview = spawn(process.execPath, [path.join(client, 'node_modules/vite/bin/vite.js'), 'preview', '--outDir', site, '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], {
    cwd: client, detached: true, stdio: 'ignore',
    env: { ...process.env, POLICYDESK_LAN_PICTURES_FROM: `http://127.0.0.1:${storagePort}` },
  })
  try {
    await expect.poll(() => rawGet(port, '/').catch(() => ''), { timeout: 60_000 }).toContain('the web client')

    const pictures = [
      '/storage/v1/object/public/avatars/0f8a-1/9b2c-3.png',
      '/storage/v1/object/public/workspace-banners/0f8a-1/9b2c-3.webp',
      // Converted pictures: a wide and an icon file next to each other.
      '/storage/v1/object/public/workspace-banners/0f8a-1/9b2c-3-wide.webp',
      '/storage/v1/object/public/workspace-banners/0f8a-1/9b2c-3-icon.webp',
    ]
    for (const picture of pictures) expect(await rawGet(port, picture)).toBe('from-storage')
    expect(reached).toEqual(pictures)

    const others = [
      '/rest/v1/profiles',
      '/auth/v1/admin/users',
      '/storage/v1/bucket',
      '/storage/v1/object/public/private/0f8a-1/9b2c-3.png',
      '/storage/v1/object/public/avatars/../../../../rest/v1/profiles',
      '/storage/v1/object/public/avatars/0f8a-1/..%2f..%2frest%2fv1%2fprofiles',
      '/storage/v1/object/public/avatars/0f8a-1/9b2c-3.png/../../../../../rest/v1/profiles',
      '/storage/v1/object/public/avatars/0f8a-1/9b2c-3.png?download=../x',
      '/x/storage/v1/object/public/avatars/0f8a-1/9b2c-3.png',
      '/storage/v1/object/public/avatars/0f8a-1/9b2c-3/wide.webp',
      '/storage/v1/object/public/avatars/0f8a-1/../wide.webp',
      '/storage/v1/object/public/avatars/0f8a-1%2f9b2c-3.png',
      '/storage/v1/object/public/avatars/0f8a-1/%2e%2e/9b2c-3.png',
      '/storage/v1/object/public/avatars%2f0f8a-1/9b2c-3.png',
    ]
    for (const other of others) await rawGet(port, other)
    expect(reached).toEqual(pictures)

    // Read-only: nothing that could write reaches storage, even on a picture's own path.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await fetch(`http://127.0.0.1:${port}${pictures[0]}`, { method })
      expect(response.status, method).toBe(404)
    }
    const head = await fetch(`http://127.0.0.1:${port}${pictures[0]}`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(reached).toEqual([...pictures, pictures[0]])
  } finally {
    await stopProcessGroup(preview)
    storage.close()
    rmSync(site, { recursive: true, force: true })
  }
})
