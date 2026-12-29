import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { writeSafely } from './writeSafely'

test.skipIf(process.platform === 'win32')('saving keeps who may read and write the file', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'save-'))
  try {
    const file = join(folder, 'plan.opencalque')
    for (const mode of [0o600, 0o664]) {
      writeFileSync(file, 'before')
      chmodSync(file, mode)
      await writeSafely(file, 'after')
      expect([readFileSync(file, 'utf8'), statSync(file).mode & 0o777]).toEqual(['after', mode])
    }
    await writeSafely(join(folder, 'new.opencalque'), 'new')
    expect(readFileSync(join(folder, 'new.opencalque'), 'utf8')).toBe('new')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
