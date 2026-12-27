import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { superviseChildren } from './start-children.mjs'

function child() {
  return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, pid: 42 })
}

test('runner failures leave the API and web client running', () => {
  const api = child()
  const web = child()
  const jobs = child()
  const stopped = []
  const warnings = []
  const group = superviseChildren([api, web, jobs], jobs, {
    stopChild: (child) => stopped.push(child),
    onStop: (code) => stopped.push(code),
    onClose: () => stopped.push('closed'),
    warn: (message) => warnings.push(message),
  })

  jobs.emit('error', new Error('private path'))
  jobs.exitCode = 1
  jobs.emit('close', 1, null)
  assert.equal(group.stopping, false)
  assert.deepEqual(stopped, [])
  assert.match(warnings.join('\n'), /Scheduled jobs runner.*stopped.*application.*running/)
  assert.doesNotMatch(warnings.join('\n'), /private path/)

  group.stop(0)
  assert.deepEqual(stopped, [0, api, web])
  api.emit('close', 0, null)
  web.emit('close', 0, null)
  assert.deepEqual(stopped, [0, api, web, 'closed'])
})

test('application shutdown waits for the running jobs child before handing over', () => {
  const api = child()
  const jobs = child()
  const events = []
  const group = superviseChildren([api, jobs], jobs, {
    stopChild: (child) => events.push(child),
    onStop: (code) => events.push(code),
    onClose: () => events.push('handover'),
    warn: (message) => events.push(message),
  })

  group.stop(0)
  api.emit('close', 0, null)
  assert.deepEqual(events, [0, api, jobs])
  jobs.emit('close', 0, null)
  assert.deepEqual(events, [0, api, jobs, 'handover'])
})
