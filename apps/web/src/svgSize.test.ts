import { describe, expect, it } from 'vitest'
import { sizedSvg } from './svgSize'

describe('the size an SVG is drawn at', () => {
  it('takes the place of the size on paper, or is added', () => {
    expect(sizedSvg('<svg xmlns="x" width="297mm" height="210mm" viewBox="0 0 1 1">\n</svg>', 8, 4)).toBe('<svg width="8" height="4" xmlns="x" viewBox="0 0 1 1">\n</svg>')
    expect(sizedSvg('<svg xmlns="x" viewBox="0 0 1 1"><image width="1" height="1"/></svg>', 8, 4)).toBe('<svg width="8" height="4" xmlns="x" viewBox="0 0 1 1"><image width="1" height="1"/></svg>')
  })

  it('takes no long time over a hostile text', () => {
    const started = performance.now()
    sizedSvg('<svg'.repeat(100_000), 1, 1)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
