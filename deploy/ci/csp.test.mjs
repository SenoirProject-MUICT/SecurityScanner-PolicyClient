import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { contentSecurityPolicy } from '../web/csp.mjs'

const hash = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`
const directive = (policy, name) => policy.split('; ').find(part => part.startsWith(name + ' '))

test('allows each inline script by its hash and no other inline script', () => {
  const html = '<head><script>\n  one()\n</script><script type="module" src="/a.js"></script><script>two()</script></head>'
  const scripts = directive(contentSecurityPolicy(html), 'script-src')
  assert.equal(scripts, `script-src 'self' ${hash('\n  one()\n')} ${hash('two()')}`)
})

test('finds inline scripts however a browser lets the tags be written', () => {
  const scripts = directive(contentSecurityPolicy('<SCRIPT>one()</SCRIPT ><script>two()</script\n x>'), 'script-src')
  assert.equal(scripts, `script-src 'self' ${hash('one()')} ${hash('two()')}`)
})

test('allows the real theme script of the app', () => {
  const html = readFileSync(new URL('../../apps/client/index.html', import.meta.url), 'utf8')
  const body = html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('</script>'))
  assert.ok(directive(contentSecurityPolicy(html), 'script-src').includes(hash(body)))
})

test('lets the GitHub App form be sent to GitHub and nothing be framed', () => {
  const policy = contentSecurityPolicy('<head></head>')
  assert.equal(directive(policy, 'form-action'), "form-action 'self' https://github.com")
  assert.equal(directive(policy, 'frame-ancestors'), "frame-ancestors 'none'")
  assert.equal(directive(policy, 'object-src'), "object-src 'none'")
  assert.doesNotMatch(directive(policy, 'script-src'), /unsafe/)
})
