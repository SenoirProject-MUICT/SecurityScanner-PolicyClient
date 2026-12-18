import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Temporary muted-gate verification spec runs on mock only.')

test('TEMP verify muted gate', async () => {
  expect(false, 'Intentional failure to verify the muted-test Playwright CI gate').toBe(true)
})
