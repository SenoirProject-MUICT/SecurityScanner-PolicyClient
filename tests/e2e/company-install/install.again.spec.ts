import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'

test('repair keeps the keys and address and starts stopped services @regression', async ({ request }) => {
  test.setTimeout(180_000)
  const sudo = (...args: string[]) => execFileSync('sudo', args, { encoding: 'utf8' })
  const settings = () => sudo('sha256sum', '/etc/zentra/secrets.env', '/etc/zentra/settings.env')
  const before = settings()
  sudo('zentra', 'stop')
  const result = sudo('sh', process.env.INSTALL_SCRIPT!, '--yes')
  expect(result.includes('already installed')).toBe(true)
  expect(result.includes('Setup code')).toBe(false)
  expect(settings() === before).toBe(true)
  expect((await request.get('https://' + process.env.INSTALL_IP + '/api/v1/health/ready',
    { ignoreHTTPSErrors: true })).ok()).toBe(true)
})
