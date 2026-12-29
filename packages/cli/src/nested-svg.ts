/** An SVG made by `toSVG` (it starts with its "<svg" tag) placed at (x, y), its viewBox kept at its scale. */
export function nested(svg: string, x: number, y: number): { svg: string; width: number; height: number } {
  const [minX, minY, width, height] = /viewBox="([^"]+)"/.exec(svg)![1].split(' ').map(Number)
  // An elevation clips what it draws at its ends, and resvg panics, ending the process, on a clip
  // round a level line (a box of no height). Each view here takes in the whole object: no clip is needed.
  const inner = svg
    .replace(/^<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/ clip-path="[^"]*"/g, '')
  return { svg: `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${minX} ${minY} ${width} ${height}" overflow="hidden">${inner}</svg>`, width, height }
}
