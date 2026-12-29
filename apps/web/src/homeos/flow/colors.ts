/* The colour scales of the flow view, as stops from the lowest value to the highest, 0 to 1 a channel. */

import type { ColourBy } from './layers/types'

export type { ColourBy }

type Rgb = [number, number, number]

const hex = (s: string): Rgb => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255) as Rgb

export const SCALES: Record<ColourBy, string[]> = {
  speed: ['#3d63e8', '#14b4dc', '#35d07f', '#f5df2e', '#ff5a24'],
  temperature: ['#3f7bf0', '#4cc9ea', '#d5d8df', '#f7a14a', '#e8413c'],
  pressure: ['#7b52d6', '#8f9ae8', '#d5d8df', '#b9d77a', '#3f9b4f'],
  age: ['#e8f6ff', '#76d0e0', '#4f9bd6', '#8f78d8', '#d9649c'],
}

/** The order the shaders number the quantities in. */
export const KINDS: ColourBy[] = ['speed', 'temperature', 'pressure', 'age']

const STOPS = Object.fromEntries(KINDS.map((by) => [by, SCALES[by].map(hex)])) as Record<ColourBy, Rgb[]>

/** Writes the colour of `value` in `range` into `out` from `at`. */
export function colourInto(by: ColourBy, value: number, range: [number, number], out: Float32Array, at: number): void {
  const stops = STOPS[by]
  const span = range[1] - range[0]
  const x = Math.max(0, Math.min(1, span > 0 ? (value - range[0]) / span : 0)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  const f = x - i
  for (let c = 0; c < 3; c++) out[at + c] = stops[i][c] + (stops[i + 1][c] - stops[i][c]) * f
}
