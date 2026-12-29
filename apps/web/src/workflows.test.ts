import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'

const folder = resolve(__dirname, '../../../.github/workflows')

test('the workflows run pinned actions, keep no token in the checkout, and write only to publish', () => {
  for (const name of readdirSync(folder)) {
    const text = readFileSync(resolve(folder, name), 'utf8')
    for (const [, action] of text.matchAll(/uses: (\S+)/g)) expect([name, action]).toEqual([name, expect.stringMatching(/@[0-9a-f]{40}$/)])
    expect([name, text.match(/persist-credentials: false/g)?.length]).toEqual([name, text.match(/actions\/checkout@/g)?.length])
    // For the whole workflow, reading; writing only where a job says so.
    expect([name, /^permissions:\n {2}contents: read\n/m.test(text)]).toEqual([name, true])
    expect([name, text.match(/contents: write/g)?.length ?? 0]).toEqual([name, name === 'release.yml' ? 1 : 0])
  }
})
