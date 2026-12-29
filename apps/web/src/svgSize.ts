/**
 * An SVG made by `toSVG` or `sheetSVG` (it starts with its "<svg" tag) drawn at `width` by `height`
 * pixels, rather than at the size on paper a sheet states.
 */
export function sizedSvg(svg: string, width: number, height: number): string {
  return svg.replace(/^(<svg[^>]*?) width="[^"]*mm" height="[^"]*mm"/, '$1').replace('<svg ', `<svg width="${width}" height="${height}" `)
}
