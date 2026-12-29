import { expect, test } from 'vitest'
import { claudeArgs } from './claudeArgs'

test('a conversation or a model cannot be taken for an option of the CLI', () => {
  const fixed = claudeArgs({}, false)
  for (const hostile of ['--chrome', '--ide', '-c', '', 'a b', 'a;b']) expect(claudeArgs({ session: hostile, model: hostile }, false)).toEqual(fixed)
  expect(claudeArgs({ session: '0b1f6c2e-9d4a-4f57-8a2b-1c3d5e7f9a0b', model: 'claude-sonnet-5-5[1m]' }, false).slice(fixed.length)).toEqual(['--resume', '0b1f6c2e-9d4a-4f57-8a2b-1c3d5e7f9a0b', '--model', 'claude-sonnet-5-5[1m]'])
})
