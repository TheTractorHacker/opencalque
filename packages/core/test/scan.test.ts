import { describe, expect, it } from 'vitest'
import { nextGridLabel } from '../src'
import { splitBraces, trailingNumber } from '../src/scan'

/** Every text of up to `length` characters of `alphabet`. */
function every(alphabet: string[], length: number): string[] {
  let all = ['']
  let last = ['']
  for (let i = 0; i < length; i++) {
    last = last.flatMap((text) => alphabet.map((c) => text + c))
    all = all.concat(last)
  }
  return all
}

const quickly = (run: () => unknown) => {
  const started = performance.now()
  run()
  expect(performance.now() - started).toBeLessThan(1000)
}

/** The grid labels as regular expressions read them, before 3.2.2. */
function oldGridLabel(label: string): string {
  const number = /^(.*?)(\d+)$/.exec(label)
  if (number) return number[1] + String(Number(number[2]) + 1).padStart(number[2].length, '0')
  const letters = /^(.*?)([A-Z]+|[a-z]+)$/.exec(label)
  if (!letters) return label
  const first = letters[2] === letters[2].toUpperCase() ? 'A' : 'a'
  const chars = letters[2].split('')
  let i = chars.length - 1
  while (i >= 0 && chars[i].toUpperCase() === 'Z') chars[i--] = first
  if (i < 0) chars.unshift(first)
  else chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1)
  return letters[1] + chars.join('')
}

describe('text read by hand reads as the regular expressions did', () => {
  it('the next grid label', () => {
    for (const label of every(['A', 'Z', 'a', 'z', '0', '9', ' ', "'", '\n'], 4)) expect(nextGridLabel(label), JSON.stringify(label)).toBe(oldGridLabel(label))
  })

  it('the number a name ends with', () => {
    for (const name of every(['a', '1', '0', ' ', '\n'], 5)) expect(trailingNumber(name), JSON.stringify(name)).toBe(/(\d+)\s*$/.exec(name)?.[1])
  })

  it('the expressions between braces', () => {
    for (const text of every(['a', '{', '}', '\n'], 6)) expect(splitBraces(text), JSON.stringify(text)).toEqual(text.split(/\{([^}]*)\}/))
  })

  it('takes no long time over a hostile text', () => {
    quickly(() => nextGridLabel(`${'0'.repeat(200_000)}x`))
    quickly(() => nextGridLabel(`${'a'.repeat(200_000)}!`))
    quickly(() => trailingNumber(`${'0'.repeat(200_000)}x`))
    quickly(() => splitBraces('{{|'.repeat(100_000)))
  })
})
