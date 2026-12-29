import { describe, expect, it } from 'vitest'
import { nested } from '../src/nested-svg'

describe('an SVG placed in another', () => {
  it('keeps what it draws, without clips', () => {
    const placed = nested('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 1 20 30">\n<g clip-path="url(#clip1)"><rect/></g>\n</svg>\n', 5, 6)
    expect(placed).toEqual({ svg: '<svg x="5" y="6" width="20" height="30" viewBox="0 1 20 30" overflow="hidden">\n<g><rect/></g>\n</svg>', width: 20, height: 30 })
  })

  it('takes no long time over a hostile text', () => {
    const started = performance.now()
    nested(`${'<svg'.repeat(100_000)} viewBox="0 0 1 1"`, 0, 0)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
