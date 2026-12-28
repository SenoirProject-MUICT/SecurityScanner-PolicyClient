import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'

test('IP prompts, HTTP warning and final confirmation @regression', () => {
  const output = execFileSync('sudo', ['sh', process.env.INSTALL_SCRIPT!], {
    input: 'localhost\nzentra\n\n2\n\n2\nyes\nn\n', encoding: 'utf8',
  })
  for (const text of ['Step 1 of 2: Web address', 'Type the address people will use', 'No domain yet?',
    'You can add a domain later.', 'On a cloud server', 'Other computers', "That isn't a full address",
    'Step 2 of 2: Connection', 'Encrypted (recommended)', 'Browsers show a warning', 'Not encrypted',
    'For testing', 'Choose 1 or 2', 'Without encryption', 'Passwords and the setup code',
    'API keys are refused', "Copy buttons don't work", "GitHub can't send changes",
    "Email can't be connected", 'to continue without encryption', 'Ready to install',
    'Address      http://', 'Connection   Not encrypted', '/var/lib/docker/volumes', 'Start? [Y/n]']) {
    expect(output).toContain(text)
  }
  expect(output).not.toContain('Setup code   ')
})
