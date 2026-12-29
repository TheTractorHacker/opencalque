import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { DIALOG_TEXTS } from '../../../web/src/dialogTexts'
import { dialogWords } from './dialogWords'

test('the window names a language and supplies no word of a dialog', () => {
  // Every language the app has: one file each.
  for (const code of readdirSync(join(__dirname, '../../../web/src/locales')).map((file) => file.replace('.ts', ''))) {
    const words = dialogWords(code)
    for (const [key, english] of Object.entries(DIALOG_TEXTS)) expect([code, key, words[key as keyof typeof words] === english]).toEqual([code, key, false])
    expect(words.connect).toContain('{origin}')
    expect(words.connectHome).toContain('{url}')
  }
  for (const hostile of ['en', 'xx', '__proto__', 'constructor', { allow: 'OK' }, undefined]) expect(dialogWords(hostile)).toEqual(DIALOG_TEXTS)
})
