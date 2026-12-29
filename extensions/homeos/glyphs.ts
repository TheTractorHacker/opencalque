/**
 * The pictogram of each device on the plan. Plain line art in the weights of the built-in symbols:
 * frame and pictogram at the default weight, no colour (the layer gives it).
 *
 * Coordinates are fractions of the symbol's half width and half depth, from its centre, +Y the way
 * it faces. A `Pen` turns them into millimetres, or into expressions for what is resized.
 */
export type Shape = Record<string, unknown>
type N = number | string

export interface Pen {
  /** A line through the points. */
  line(...points: [number, number][]): Shape
  /** A closed outline through the points. */
  shape(...points: [number, number][]): Shape
  box(x0: number, y0: number, x1: number, y1: number, radius?: number): Shape
  circle(x: number, y: number, r: number): Shape
  dot(x: number, y: number, r: number): Shape
  arc(x: number, y: number, r: number, from: number, to: number): Shape
  text(value: string, y?: number, size?: number): Shape
  /** `count` shapes, one each step along X or Y: `make` is given the offset to add. */
  row(count: number, step: number, make: (offset: number) => Shape): Shape[]
}

/** `halfW` and `halfD` in mm (or expressions of them), `middle` the Y of the centre. */
export function pen(halfW: N, halfD: N, middle: N): Pen {
  const numbers = typeof halfW === 'number' && typeof halfD === 'number'
  const unit: N = numbers ? Math.min(halfW as number, halfD as number) : `min(${halfW}, ${halfD})`
  const times = (f: number, by: N): N => (typeof by === 'number' ? Math.round(f * by * 100) / 100 : `${f} * ${by}`)
  const x = (f: number) => times(f, halfW)
  const y = (f: number): N => {
    const v = times(f, halfD)
    return typeof v === 'number' && typeof middle === 'number' ? v + middle : `${middle} + ${v}`
  }
  // What must stay round or square is measured by the smaller half.
  const r = (f: number) => times(f, unit)
  // A pictogram is what the symbol says, so it is drawn at the weight of the frame: at half weight it faded at 1:100.
  const thin = {}
  const path = (points: [number, number][], closed: boolean): Shape => ({ path: points.map(([a, b]) => [x(a), y(b)]), closed, ...thin })
  return {
    line: (...points) => path(points, false),
    shape: (...points) => path(points, true),
    box: (x0, y0, x1, y1, radius) => ({ ...path([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], true), ...(radius ? { radius: r(radius) } : {}) }),
    circle: (a, b, size) => ({ ellipse: { cx: x(a), cy: y(b), rx: r(size), ry: r(size) }, ...thin }),
    dot: (a, b, size) => ({ ellipse: { cx: x(a), cy: y(b), rx: r(size), ry: r(size) }, fill: 'stroke', ...thin }),
    arc: (a, b, size, from, to) => ({ arc: { cx: x(a), cy: y(b), r: r(size), from, to }, ...thin }),
    text: (value, at = 0, size = 0.6) => ({ text: { x: 0, y: y(at + size * 0.36), value, size: r(size), align: 'center' } }),
    row: (count, step, make) => Array.from({ length: count }, (_, i) => make((i - (count - 1) / 2) * step)),
  }
}

/** Radio waves going up from a point. */
const waves = (p: Pen, x: number, y: number, ...radii: number[]) => radii.map((r) => p.arc(x, y, r, 225, 315))
const spokes = (p: Pen, angles: number[], from: number, to: number) =>
  angles.map((a) => p.line([from * Math.cos((a * Math.PI) / 180), from * Math.sin((a * Math.PI) / 180)], [to * Math.cos((a * Math.PI) / 180), to * Math.sin((a * Math.PI) / 180)]))
const bolt = (p: Pen) => p.shape([0.1, -0.6], [-0.35, 0.08], [-0.02, 0.08], [-0.12, 0.6], [0.35, -0.1], [0.02, -0.1])
const flame = (p: Pen) => [-0.35, 0, 0.35].map((x) => p.line([x, 0.5], [x - 0.12, 0.2], [x + 0.12, -0.15], [x, -0.5]))
const snow = (p: Pen, x = 0, y = 0, s = 0.35) => [0, 60, 120].map((a) => {
  const [dx, dy] = [s * Math.cos((a * Math.PI) / 180), s * Math.sin((a * Math.PI) / 180)]
  return p.line([x - dx, y - dy], [x + dx, y + dy])
})
const flow = (p: Pen) => [-0.5, 0, 0.5].map((x) => p.line([x - 0.14, 0.55], [x, 0.8], [x + 0.14, 0.55]))
const drop = (p: Pen) => [p.line([-0.32, 0.1], [0, -0.55], [0.32, 0.1]), p.arc(0, 0.14, 0.32, -7, 187)]
const ports = (p: Pen, count: number, y: number) => p.row(count, 1.7 / count, (x) => p.box(x - 0.55 / count, y - 0.25, x + 0.55 / count, y + 0.25))

/** The pictogram of each device, inside its frame, by kind without "tech.". */
export const GLYPHS: Record<string, (p: Pen) => Shape[]> = {
  keystone: (p) => [p.shape([-0.55, -0.45], [0.55, -0.45], [0.55, 0.25], [0.25, 0.25], [0.25, 0.5], [-0.25, 0.5], [-0.25, 0.25], [-0.55, 0.25]), ...p.row(4, 0.22, (x) => p.line([x, -0.45], [x, -0.15]))],
  wallplate: (p) => [p.box(-0.65, -0.7, 0.65, 0.7, 0.15), p.box(-0.35, -0.45, 0.35, -0.05), p.box(-0.35, 0.1, 0.35, 0.5)],
  cableentry: (p) => [p.circle(0, 0, 0.55), p.circle(0, 0, 0.3), p.line([-0.95, 0], [-0.55, 0]), p.line([0.55, 0], [0.95, 0]), p.line([0.72, -0.2], [0.95, 0], [0.72, 0.2])],
  patchpanel: (p) => ports(p, 8, 0),
  conduit: (p) => [p.line([-1, 0], [1, 0]), ...[-0.92, 0, 0.92].map((x) => p.line([x, -1], [x, 1]))],
  termbox: (p) => [p.circle(0, 0, 0.22), ...spokes(p, [0, 90, 180, 270], 0.22, 0.75), ...[0, 90, 180, 270].map((a) => p.dot(0.75 * Math.round(Math.cos((a * Math.PI) / 180)), 0.75 * Math.round(Math.sin((a * Math.PI) / 180)), 0.1))],
  router: (p) => [p.circle(0, 0, 0.8), p.line([-0.45, 0], [0.45, 0]), p.line([0, -0.45], [0, 0.45]), p.line([0.27, -0.15], [0.45, 0], [0.27, 0.15]), p.line([-0.27, -0.15], [-0.45, 0], [-0.27, 0.15]), p.line([-0.15, -0.27], [0, -0.45], [0.15, -0.27]), p.line([-0.15, 0.27], [0, 0.45], [0.15, 0.27])],
  switch: (p) => [...ports(p, 8, 0.25), p.line([-0.5, -0.45], [0.5, -0.45]), p.line([0.4, -0.65], [0.5, -0.45], [0.4, -0.25]), p.line([-0.4, -0.65], [-0.5, -0.45], [-0.4, -0.25])],
  ap: (p) => [p.dot(0, 0.35, 0.13), ...waves(p, 0, 0.35, 0.38, 0.62, 0.86)],
  server: (p) => [...[-0.55, 0, 0.55].flatMap((y) => [p.box(-0.75, y - 0.2, 0.75, y + 0.2), p.dot(0.52, y, 0.07), p.line([-0.55, y], [0, y])])],
  rack: (p) => [p.box(-0.8, -0.85, 0.8, 0.85), ...[-0.55, -0.25, 0.05, 0.35, 0.65].map((y) => p.line([-0.8, y], [0.8, y]))],
  nas: (p) => [p.box(-0.75, -0.7, 0.75, 0.7, 0.12), ...[-0.38, 0, 0.38].map((x) => p.line([x, -0.45], [x, 0.25])), p.dot(-0.38, 0.45, 0.07), p.dot(0, 0.45, 0.07)],
  modem: (p) => [p.box(-0.8, 0.05, 0.8, 0.6, 0.08), p.line([-0.55, 0.05], [-0.7, -0.7]), p.line([0.55, 0.05], [0.7, -0.7]), ...[-0.45, -0.15, 0.15].map((x) => p.dot(x, 0.33, 0.07)), ...waves(p, 0, -0.22, 0.2, 0.42)],
  poe: (p) => [p.box(-0.8, -0.65, 0.8, 0.65, 0.12), bolt(p), p.line([-1, 0], [-0.8, 0]), p.line([0.8, 0], [1, 0])],
  nvr: (p) => [p.box(-0.85, -0.6, 0.85, 0.6, 0.1), p.circle(-0.3, 0, 0.32), p.dot(-0.3, 0, 0.1), p.shape([0.2, -0.25], [0.62, 0], [0.2, 0.25])],
  bulb: (p) => [p.arc(0, -0.18, 0.56, 125, 415), p.line([-0.32, 0.28], [-0.25, 0.75], [0.25, 0.75], [0.32, 0.28]), p.line([-0.27, 0.55], [0.27, 0.55]), ...spokes(p, [180, 225, 270, 315, 0], 0.75, 0.98)],
  relay: (p) => [p.line([-0.9, 0.2], [-0.45, 0.2]), p.dot(-0.45, 0.2, 0.09), p.line([-0.45, 0.2], [0.4, -0.35]), p.dot(0.45, 0.2, 0.09), p.line([0.45, 0.2], [0.9, 0.2]), p.box(-0.3, 0.42, 0.3, 0.75)],
  smartplug: (p) => [p.circle(-0.1, 0.1, 0.55), p.line([-0.3, -0.1], [-0.3, 0.2]), p.line([0.1, -0.1], [0.1, 0.2]), p.dot(-0.1, 0.4, 0.07), ...[0.35, 0.6].map((r) => p.arc(0.3, -0.3, r, 285, 345))],
  voice: (p) => [p.box(-0.22, -0.65, 0.22, 0.12, 0.22), p.arc(0, -0.05, 0.45, 0, 180), p.line([0, 0.4], [0, 0.68]), p.line([-0.28, 0.68], [0.28, 0.68])],
  display: (p) => [p.box(-0.8, -0.55, 0.8, 0.4, 0.1), p.line([-0.25, 0.68], [0.25, 0.68]), p.line([0, 0.4], [0, 0.68]), p.box(-0.6, -0.35, -0.1, 0.2), p.line([0.15, -0.28], [0.6, -0.28]), p.line([0.15, -0.05], [0.6, -0.05])],
  hub: (p) => [p.circle(0, 0, 0.2), ...spokes(p, [30, 150, 270], 0.2, 0.6), ...[30, 150, 270].map((a) => p.circle(0.75 * Math.cos((a * Math.PI) / 180), 0.75 * Math.sin((a * Math.PI) / 180), 0.15))],
  contact: (p) => [p.box(-0.55, -0.55, -0.1, 0.55, 0.08), p.box(0.15, -0.35, 0.45, 0.35, 0.08), p.line([-0.02, -0.12], [-0.02, 0.12])],
  presence: (p) => [p.circle(-0.3, -0.22, 0.17), p.line([-0.55, 0.45], [-0.55, 0.12], [-0.3, 0], [-0.05, 0.12], [-0.05, 0.45]), ...[0.3, 0.52, 0.74].map((r) => p.arc(0, 0, r, -40, 40))],
  climate: (p) => [p.line([-0.42, 0.18], [-0.42, -0.55]), p.line([-0.16, 0.18], [-0.16, -0.55]), p.arc(-0.29, -0.55, 0.13, 180, 360), p.arc(-0.29, 0.38, 0.24, -57, 237), p.dot(-0.29, 0.38, 0.11), p.line([0.38, -0.3], [0.18, 0.12]), p.line([0.38, -0.3], [0.58, 0.12]), p.arc(0.38, 0.14, 0.2, -5, 185)],
  lux: (p) => [p.circle(0, 0, 0.3), ...spokes(p, [0, 45, 90, 135, 180, 225, 270, 315], 0.48, 0.75)],
  leak: (p) => drop(p),
  co: (p) => [p.circle(0, 0, 0.68), p.text('CO', 0, 0.62)],
  vibration: (p) => [p.box(-0.22, -0.45, 0.22, 0.45, 0.08), ...[-1, 1].flatMap((s) => [p.line([s * 0.42, -0.35], [s * 0.54, -0.18], [s * 0.42, 0], [s * 0.54, 0.18], [s * 0.42, 0.35]), p.line([s * 0.68, -0.22], [s * 0.76, 0], [s * 0.68, 0.22])])],
  lock: (p) => [p.box(-0.5, -0.05, 0.5, 0.7, 0.1), p.line([-0.3, -0.05], [-0.3, -0.35]), p.arc(0, -0.35, 0.3, 180, 360), p.line([0.3, -0.35], [0.3, -0.05]), p.dot(0, 0.28, 0.1), p.line([0, 0.3], [0, 0.5])],
  reader: (p) => [p.box(-0.65, -0.45, 0.05, 0.6, 0.1), p.line([-0.5, -0.2], [-0.1, -0.2]), ...[0.25, 0.48, 0.71].map((r) => p.arc(0.1, 0.05, r, -45, 45))],
  keypad: (p) => [p.box(-0.6, -0.8, 0.6, 0.8, 0.12), ...[-0.42, -0.1, 0.22, 0.54].flatMap((y) => [-0.3, 0, 0.3].map((x) => p.dot(x, y, 0.085)))],
  alarmpanel: (p) => [p.shape([0, -0.8], [0.65, -0.55], [0.55, 0.3], [0, 0.8], [-0.55, 0.3], [-0.65, -0.55]), p.line([-0.28, 0], [-0.06, 0.24], [0.32, -0.24])],
  siren: (p) => [p.shape([-0.5, -0.25], [-0.15, -0.25], [0.3, -0.62], [0.3, 0.62], [-0.15, 0.25], [-0.5, 0.25]), ...[0.3, 0.52].map((r) => p.arc(0.35, 0, r, -50, 50))],
  actuator: (p) => [p.box(-0.8, -0.2, 0.05, 0.2), p.line([0.05, 0], [0.75, 0]), p.circle(-0.62, 0, 0.09), p.line([0.55, -0.18], [0.75, 0], [0.55, 0.18]), p.line([0.85, -0.45], [0.85, 0.45])],
  circuit: (p) => [p.circle(0, 0, 0.75), bolt(p)],
  ups: (p) => [p.box(-0.6, -0.55, 0.6, 0.7, 0.08), p.box(-0.25, -0.7, 0.25, -0.55), bolt(p)],
  // Resizable and always free: its outlets stay inside it however it is stretched.
  pdu: (p) => p.row(6, 0.29, (x) => ({ ellipse: { cx: `${x} * w / 2`, cy: 0, rx: 'min(0.06 * w, 0.275 * d)', ry: 'min(0.06 * w, 0.275 * d)' } })),
  battery: (p) => [p.box(-0.7, -0.45, 0.6, 0.45, 0.1), p.box(0.6, -0.18, 0.75, 0.18), ...[-0.45, -0.15, 0.15].map((x) => p.box(x - 0.1, -0.25, x + 0.1, 0.25))],
  windowac: (p) => [...snow(p, 0, -0.25, 0.4), ...flow(p), ...[0.15, 0.3].map((y) => p.line([-0.7, y], [0.7, y]))],
  portableac: (p) => [...snow(p, 0, -0.2, 0.45), ...flow(p), p.circle(0, -0.78, 0.12)],
  airhandler: (p) => [p.circle(0, 0, 0.65), ...spokes(p, [0, 120, 240], 0.12, 0.6), p.circle(0, 0, 0.12), p.line([-1, -0.72], [1, -0.72])],
  heater: (p) => flame(p),
  dehumidifier: (p) => [...drop(p), p.line([-0.6, 0.7], [0.6, -0.65])],
  supplyvent: (p) => [p.line([-1, -1], [1, 1]), p.line([-1, 1], [1, -1]), p.box(-0.35, -0.35, 0.35, 0.35)],
  returnvent: (p) => [-0.6, -0.3, 0, 0.3, 0.6].map((y) => p.line([-0.8, y], [0.8, y])),
  ceilingfan: (p) => [p.circle(0, 0, 0.16), ...[0, 90, 180, 270].map((a) => {
    const at = (r: number, turn: number): [number, number] => [r * Math.cos(((a + turn) * Math.PI) / 180), r * Math.sin(((a + turn) * Math.PI) / 180)]
    return p.shape(at(0.18, 0), at(0.95, -7), at(1, 2), at(0.92, 12), at(0.3, 30))
  })],
}

/** Cameras are their own outline, not a pictogram in a frame: the lens points the way they look (+Y). */
export const CAMERAS: Record<string, (p: Pen) => Shape[]> = {
  'camera.fixed': (p) => [p.box(-0.55, -0.85, 0.55, 0.3, 0.1), p.shape([-0.25, 0.3], [0.25, 0.3], [0.42, 0.75], [-0.42, 0.75]), p.circle(0, -0.28, 0.3), p.dot(0, -0.28, 0.11)],
  'camera.dome': (p) => [p.circle(0, 0, 0.9), p.circle(0, 0, 0.68), p.circle(0, 0.18, 0.4), p.dot(0, 0.28, 0.18)],
  'camera.bullet': (p) => [p.box(-0.36, -0.7, 0.36, 0.5, 0.14), p.box(-0.48, 0.4, 0.48, 0.72), p.line([-0.6, -0.9], [0.6, -0.9]), p.line([0, -0.9], [0, -0.7]), p.line([-0.36, -0.15], [0.36, -0.15]), p.dot(0, 0.14, 0.13)],
  'camera.ptz': (p) => [p.circle(0, 0, 0.6), p.shape([-0.18, 0.45], [0.18, 0.45], [0.3, 0.92], [-0.3, 0.92]), p.arc(0, 0, 0.88, 140, 230), p.arc(0, 0, 0.88, -50, 40), p.line([-0.78, -0.77], [-0.57, -0.67], [-0.66, -0.45]), p.line([0.78, -0.77], [0.57, -0.67], [0.66, -0.45])],
}
