/**
 * What an object has of its own past the plain symbol and box `build.ts` makes of every device: its
 * shapes and solids, by kind, laid over what is made from its `Device` (any field of the object in
 * the extension). The drawings in all views belong here; the parameters belong in `build.ts`.
 *
 * Coordinates are those of the object: X across, Y back to front (the front towards +Y), Z up from
 * its underside. A detail is drawn in the elevations and, where it gives the shape in 3D, built of
 * slabs; 3D paints the elevations and the plan on the faces of the slabs that have no `finish`.
 * The sizes are those the product usually has: a drawing's proportions, not a product's.
 */
import { GLYPHS, pen, type Shape } from './glyphs'

type E = number | string
type More = Record<string, unknown>
type Solid = Record<string, unknown>

// ---------------------------------------------------------------------------- shapes

export const path = (points: [E, E][], more: More = {}): Shape => ({ path: points, ...more })
export const closed = (points: [E, E][], more: More = {}): Shape => ({ path: points, closed: true, ...more })
export const rect = (x0: E, y0: E, x1: E, y1: E, more: More = {}): Shape => closed([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], more)
/** A rectangle's outline that is not filled, so that what stands behind it in an elevation shows. */
const ring = (x0: E, y0: E, x1: E, y1: E, more: More = {}): Shape => path([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], more)
export const line = (x0: E, y0: E, x1: E, y1: E, more: More = {}): Shape => path([[x0, y0], [x1, y1]], more)
export const circle = (cx: E, cy: E, r: E, more: More = {}): Shape => ({ ellipse: { cx, cy, rx: r, ry: r }, ...more })
const thin = { strokeWidth: 0.5 }
export const fine = (more: More = {}) => ({ ...thin, ...more })
export const rep = (count: E, more: More = {}, as = 'i') => ({ repeat: { count, as }, ...more })
const and = (a: string | undefined, b: string) => (a ? `(${a}) && (${b})` : b)

/** An elevation, drawn with Z up from the underside: `zero` is the Y of the underside (0 standing on the floor). */
export function elevation(zero: E) {
  const y = (z: E): E => `(${zero}) - (${z})`
  return {
    y,
    rect: (x0: E, z0: E, x1: E, z1: E, more: More = {}) => rect(x0, y(z1), x1, y(z0), more),
    round: (x0: E, z0: E, x1: E, z1: E, radius: E, more: More = {}) => rect(x0, y(z1), x1, y(z0), { radius, ...more }),
    ring: (x0: E, z0: E, x1: E, z1: E, more: More = {}) => ring(x0, y(z1), x1, y(z0), more),
    line: (x0: E, z0: E, x1: E, z1: E, more: More = {}) => line(x0, y(z0), x1, y(z1), more),
    circle: (x: E, z: E, r: E, more: More = {}) => circle(x, y(z), r, more),
    text: (x: E, z: E, value: string, size: E, more: More = {}): Shape => ({ text: { x, y: y(z), value, size, align: 'center' }, ...more }),
  }
}
const floor = elevation(0)

// ---------------------------------------------------------------------------- slabs

/** A box from x0 to x1, y0 to y1, z0 to z1. */
export const block = (x0: E, x1: E, y0: E, y1: E, z0: E, z1: E, more: More = {}): Solid => ({ path: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], bottom: z0, top: z1, ...more })
export const disc = (cx: E, cy: E, rx: E, ry: E, z0: E, z1: E, more: More = {}): Solid => ({ ellipse: { cx, cy, rx, ry }, bottom: z0, top: z1, ...more })
export const dark = (more: More = {}) => ({ finish: 'dark', ...more })
export const metal = (more: More = {}) => ({ finish: 'metal', ...more })

/** A round bar lying along Y (a hose, a duct stub), as `n` slices narrowing to its top and bottom. */
export function roundAlongY(x: E, z: E, r: E, y0: E, y1: E, more: More = {}, n = 8): Solid[] {
  return Array.from({ length: n }, (_, i) => {
    const low = -1 + (2 * i) / n
    const high = -1 + (2 * (i + 1)) / n
    const half = (t: number) => `(${r}) * ${Math.max(0.3, Math.sqrt(Math.max(0, 1 - t * t))).toFixed(3)}`
    const at = (t: number): [E, E][] => [[`(${x}) - ${half(t)}`, y0], [`(${x}) + ${half(t)}`, y0], [`(${x}) + ${half(t)}`, y1], [`(${x}) - ${half(t)}`, y1]]
    return { path: at(low), upper: at(high), bottom: `(${z}) + (${r}) * ${low}`, top: `(${z}) + (${r}) * ${high}`, ...more }
  })
}

/** How many degrees a louvre is set up (or a vent deflected), and to the side, kept within what a blade turns. */
const UP = 'max(-60, min(60, louverUp))'
const SIDE = 'max(-60, min(60, louverSide))'
const tan = (a: string) => `(sin(${a}) / cos(${a}))`

/** `count` blades across an outlet on a front face at `y`, each `deep` out of it, tilted as `louverUp` says. */
function blades(x0: E, x1: E, y: E, deep: number, z0: E, step: E, count: number, more: More = {}): Solid {
  const rise = `${deep} * ${tan(UP)}`
  const low = `(${z0}) + i * (${step})`
  return {
    path: [[x0, y], [x1, y], [x1, `(${y}) + ${deep}`], [x0, `(${y}) + ${deep}`]],
    bottom: z0,
    top: z0,
    bottoms: [low, low, `${low} + ${rise}`, `${low} + ${rise}`],
    tops: [`${low} + 3`, `${low} + 3`, `${low} + 3 + ${rise}`, `${low} + 3 + ${rise}`],
    repeat: { count, as: 'i' },
    ...more,
  }
}

/** `count` upright vanes behind the blades, turned as `louverSide` says, positive toward the unit's own +X. */
function vanes(x0: E, x1: E, y: E, long: number, z0: E, z1: E, count: number, more: More = {}): Solid {
  const x = `(${x0}) + (i + 0.5) * ((${x1}) - (${x0})) / ${count}`
  const [dx, dy] = [`${long} * sin(${SIDE})`, `${long} * cos(${SIDE})`]
  return {
    path: [[`${x} - 1.5`, y], [`${x} + 1.5`, y], [`${x} + 1.5 + ${dx}`, `(${y}) + ${dy}`], [`${x} - 1.5 + ${dx}`, `(${y}) + ${dy}`]],
    bottom: z0,
    top: z1,
    repeat: { count, as: 'i' },
    ...more,
  }
}

// ---------------------------------------------------------------------------- the rack

/** As tall as its units, with a plinth and a top: 24 U is 1200 mm, 42 U about 2000 mm (a drawing's proportions, not a product's). */
const RACK_HEIGHT = 'max(1, min(units, 100)) * 44.45 + 133'
/** Where unit 1 starts above the rack's foot, in mm. */
const RACK_BOTTOM = 83

function rack(): More {
  const H = `(${RACK_HEIGHT})`
  const N = 'max(1, min(floor(units), 100))'
  const OPEN = "style == 'Open frame'"
  const CLOSED = "style != 'Open frame'"
  const CAB = "style == 'Enclosed cabinet'"
  const WALL = "style == 'Wall cabinet'"
  // The mounting rails, at the 19" holes (465 apart), drawn in where the rack is narrower.
  const RI = 'max(20, min(225, w / 2 - 55))'
  const RO = 'max(40, min(250, w / 2 - 32))'
  const MID = `((${RI}) + (${RO})) / 2`
  const unit = `${RACK_BOTTOM} + i * 44.45`
  const railTop = `${RACK_BOTTOM} + (${N}) * 44.45`
  const post = 30

  /** The frame and rails seen from in front or behind; open lines where what is racked must show. */
  const face = (numbers: boolean) => [
    floor.rect('-w / 2', 40, `-w / 2 + ${post}`, `${H} - 50`, { when: OPEN }),
    floor.rect(`w / 2 - ${post}`, 40, 'w / 2', `${H} - 50`, { when: OPEN }),
    floor.rect('-w / 2', `${H} - 50`, 'w / 2', H, { when: OPEN }),
    floor.rect('-w / 2', 40, 'w / 2', RACK_BOTTOM, { when: OPEN }),
    floor.rect('-w / 2 + 10', 0, '-w / 2 + 70', 40, { when: OPEN }),
    floor.rect('w / 2 - 70', 0, 'w / 2 - 10', 40, { when: OPEN }),
    // Cabinets: their outline, the door or panel inside it, and what they stand on.
    floor.ring('-w / 2', `(${CAB}) ? 45 : 0`, 'w / 2', H, { when: CLOSED }),
    floor.ring('-w / 2 + 22', `${RACK_BOTTOM} - 20`, 'w / 2 - 22', `${H} - 28`, { when: CLOSED, ...thin }),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 75) - 30`, 0, `${s} * (w / 2 - 75) + 30`, 45, { when: CAB })),
    // Vent slots along the plinth and the top.
    floor.line(`-w / 4 + i * (w / 2) / 9`, 55, `-w / 4 + i * (w / 2) / 9`, 72, rep(10, { when: CLOSED, ...thin })),
    floor.line(`-w / 4 + i * (w / 2) / 9`, `${H} - 40`, `-w / 4 + i * (w / 2) / 9`, `${H} - 18`, rep(10, { when: CLOSED, ...thin })),
    // Rails, a line at each unit, the three square holes of each and its number.
    ...[-1, 1].flatMap((s) => [
      floor.ring(`${s} * (${RI})`, RACK_BOTTOM, `${s} * (${RO})`, railTop, thin),
      floor.line(`${s} * (${RI})`, unit, `${s} * (${RO})`, unit, rep(N, thin)),
      ...[6.35, 22.22, 38.1].map((at) => floor.rect(`${s} * ${MID} - 4`, `${unit} + ${at} - 4`, `${s} * ${MID} + 4`, `${unit} + ${at} + 4`, rep(N, thin))),
    ]),
    ...(numbers ? [floor.text(`-(${RO}) - 14`, `${unit} + 14`, '{i + 1}', 18, rep(N, { when: OPEN }))] : []),
  ]
  const door = [
    floor.rect('w / 2 - 20', `${H} / 2 - 70`, 'w / 2 - 6', `${H} / 2 + 70`, { when: CLOSED }),
    floor.circle('w / 2 - 13', `${H} / 2 - 45`, 4, { when: CLOSED, ...thin }),
  ]
  const front = [...face(true), ...door]
  // Behind, an open frame shows its rails; a cabinet its vented rear panel, which hides what it holds.
  const back = [
    ...face(false).map((shape) => ({ ...shape, when: and(shape.when as string | undefined, OPEN) })),
    floor.rect('-w / 2', `(${CAB}) ? 45 : 0`, 'w / 2', H, { when: CLOSED }),
    floor.rect('-w / 2 + 30', RACK_BOTTOM, 'w / 2 - 30', `${H} - 45`, { when: CLOSED, ...thin }),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 75) - 30`, 0, `${s} * (w / 2 - 75) + 30`, 45, { when: CAB })),
    ...[0.2, 0.7].map((at) => floor.line(`-w / 2 + 70`, `${H} * ${at} + i * 18`, `w / 2 - 70`, `${H} * ${at} + i * 18`, rep(5, { when: CLOSED, ...thin }))),
  ]
  const side = [
    // Open: corner posts, base, top, the rails seen edge on.
    ...[['-d / 2', `-d / 2 + ${post}`], [`d / 2 - ${post}`, 'd / 2']].map(([a, b]) => floor.rect(a, 40, b, `${H} - 50`, { when: OPEN })),
    floor.rect('-d / 2', `${H} - 50`, 'd / 2', H, { when: OPEN }),
    floor.rect('-d / 2', 40, 'd / 2', RACK_BOTTOM, { when: OPEN }),
    floor.rect('-d / 2 + 10', 0, '-d / 2 + 80', 40, { when: OPEN }),
    floor.rect('d / 2 - 80', 0, 'd / 2 - 10', 40, { when: OPEN }),
    ...['d / 2 - 80', 'd / 2 - 53', '-d / 2 + 50', '-d / 2 + 77'].map((y) => floor.line(y, RACK_BOTTOM, y, `${H} - 50`, { when: OPEN, ...thin })),
    floor.line(`-d / 2 + ${post}`, `${H} / 2`, `d / 2 - ${post}`, `${H} / 2`, { when: OPEN, ...thin }),
    // Cabinets: a side panel with its press and its vent slots.
    floor.rect('-d / 2', `(${CAB}) ? 45 : 0`, 'd / 2', H, { when: CLOSED }),
    floor.rect('-d / 2 + 35', `${RACK_BOTTOM}`, 'd / 2 - 35', `${H} - 45`, { when: CLOSED, radius: 12, ...thin }),
    floor.line('-d / 4', `${RACK_BOTTOM} + 45 + i * 20`, 'd / 4', `${RACK_BOTTOM} + 45 + i * 20`, rep(5, { when: CLOSED, ...thin })),
    floor.circle(0, `${H} / 2`, 9, { when: CLOSED, ...thin }),
    ...['-d / 2 + 30', 'd / 2 - 90'].map((y) => floor.rect(y, 0, `${y} + 60`, 45, { when: CAB })),
  ]

  const solids: Solid[] = [
    // Open frame: feet, a base and a top of bars, four posts.
    ...[-1, 1].map((s) => block(`${s} * (w / 2 - 70)`, `${s} * (w / 2 - 10)`, '-d / 2', 'd / 2', 0, 40, { when: OPEN, ...metal() })),
    ...['-d / 2', `d / 2 - ${post}`].flatMap((y) => [
      block('-w / 2', 'w / 2', y, `${y} + ${post}`, 40, RACK_BOTTOM, { when: OPEN }),
      block('-w / 2', 'w / 2', y, `${y} + ${post}`, `${H} - 50`, H, { when: OPEN }),
    ]),
    ...[-1, 1].flatMap((s) => [
      block(`${s} * (w / 2 - ${post})`, `${s} * w / 2`, `-d / 2 + ${post}`, `d / 2 - ${post}`, 40, RACK_BOTTOM, { when: OPEN }),
      block(`${s} * (w / 2 - ${post})`, `${s} * w / 2`, `-d / 2 + ${post}`, `d / 2 - ${post}`, `${H} - 50`, H, { when: OPEN }),
      block(`${s} * (w / 2 - ${post})`, `${s} * w / 2`, `-d / 2`, `-d / 2 + ${post}`, RACK_BOTTOM, `${H} - 50`, { when: OPEN }),
      block(`${s} * (w / 2 - ${post})`, `${s} * w / 2`, `d / 2 - ${post}`, 'd / 2', RACK_BOTTOM, `${H} - 50`, { when: OPEN }),
      // The mounting rails, front and back: plain, so that their holes are painted on them.
      block(`${s} * (${RI})`, `${s} * (${RO})`, 'd / 2 - 80', 'd / 2 - 53', RACK_BOTTOM, `${H} - 50`),
      block(`${s} * (${RI})`, `${s} * (${RO})`, '-d / 2 + 50', '-d / 2 + 77', RACK_BOTTOM, `${H} - 50`),
    ]),
    // Cabinets: castors or a deep bottom, sides, back, a top with two fans, a glass door.
    ...[-1, 1].flatMap((s) => ['-d / 2 + 30', 'd / 2 - 90'].map((y) => block(`${s} * (w / 2 - 75) - 30`, `${s} * (w / 2 - 75) + 30`, y, `${y} + 60`, 0, 45, { when: CAB, ...dark() }))),
    block('-w / 2', 'w / 2', '-d / 2', 'd / 2', 45, RACK_BOTTOM, { when: CAB }),
    block('-w / 2', 'w / 2', '-d / 2', 'd / 2', 0, RACK_BOTTOM, { when: WALL }),
    block('-w / 2', '-w / 2 + 8', '-d / 2', 'd / 2 - 22', RACK_BOTTOM, `${H} - 50`, { when: CLOSED }),
    block('w / 2 - 8', 'w / 2', '-d / 2', 'd / 2 - 22', RACK_BOTTOM, `${H} - 50`, { when: CLOSED }),
    block('-w / 2 + 8', 'w / 2 - 8', '-d / 2', '-d / 2 + 6', RACK_BOTTOM, `${H} - 50`, { when: CLOSED }),
    block('-w / 2', 'w / 2', '-d / 2', 'd / 2', `${H} - 50`, `${H} - 4`, { when: CLOSED }),
    ...[-1, 1].map((s) => disc(0, `${s} * d / 5`, 'min(w, d) * 0.14', 'min(w, d) * 0.14', `${H} - 4`, H, { when: CLOSED, ...dark() })),
    block('-w / 2 + 22', 'w / 2 - 22', 'd / 2 - 16', 'd / 2 - 12', `${RACK_BOTTOM} - 20`, `${H} - 50`, { when: CLOSED, finish: 'glass' }),
    block('-w / 2', '-w / 2 + 22', 'd / 2 - 22', 'd / 2', RACK_BOTTOM, `${H} - 50`, { when: CLOSED }),
    block('w / 2 - 22', 'w / 2', 'd / 2 - 22', 'd / 2', RACK_BOTTOM, `${H} - 50`, { when: CLOSED }),
    block('w / 2 - 19', 'w / 2 - 7', 'd / 2 - 4', 'd / 2', `${H} / 2 - 70`, `${H} / 2 + 70`, { when: CLOSED, ...metal() }),
  ]

  const draw = [
    rect('-w / 2', '-d / 2', 'w / 2', 'd / 2'),
    // Open frame: its four posts and the bars between them.
    ...[['-w / 2', '-d / 2'], [`w / 2 - ${post}`, '-d / 2'], [`w / 2 - ${post}`, `d / 2 - ${post}`], ['-w / 2', `d / 2 - ${post}`]].map(([x, y]) => rect(x, y, `${x} + ${post}`, `${y} + ${post}`, { when: OPEN })),
    ...[-1, 1].map((s) => line(`${s} * (w / 2 - ${post})`, `-d / 2 + ${post}`, `${s} * (w / 2 - ${post})`, `d / 2 - ${post}`, { when: OPEN, ...thin })),
    // Cabinet: its walls, the vents of its top, its door.
    rect('-w / 2 + 14', '-d / 2 + 14', 'w / 2 - 14', 'd / 2 - 22', { when: CLOSED, ...thin }),
    ...[-1, 1].map((s) => circle(0, `${s} * d / 5`, 'min(w, d) * 0.14', { when: CLOSED, ...thin })),
    line('-w / 2', 'd / 2 - 22', 'w / 2', 'd / 2 - 22', { when: CLOSED }),
    // The back of a wall cabinet, on its wall.
    line('-w / 2 + i * w / 12', '-d / 2 + 14', '-w / 2 + i * w / 12 + min(w / 24, 14)', '-d / 2', rep(12, { when: WALL, ...thin })),
    // The mounting rails, and the front.
    ...[-1, 1].flatMap((s) => ['d / 2 - 80', '-d / 2 + 50'].map((y) => rect(`${s} * (${RI})`, y, `${s} * (${RO})`, `${y} + 27`, thin))),
    line(`-(${RI})`, 'd / 2 - 50', RI, 'd / 2 - 50', { dash: [6, 4], ...thin }),
  ]
  return {
    height: RACK_HEIGHT,
    rack: { units: 'units', width: 'w', depth: 'd', bottom: RACK_BOTTOM },
    draw,
    front,
    back,
    side,
    solids,
  }
}

// ---------------------------------------------------------------------------- what goes in a rack

const RACKED = 'rackU >= 1'
const U = 'max(1, min(rackUnits, 12))'
/** A 19" device: 482.6 mm across its ears, its chassis narrower. */
const EARS = 482
const CHASSIS = 440

/** The widths and height of a device that may be racked: `free` its height when it is not. */
function sizes(free: E, freeWidth: E = 'w') {
  const W = `((${RACKED}) ? ${EARS} : ${freeWidth})`
  const B = `((${RACKED}) ? ${CHASSIS} : ${freeWidth})`
  const H = `((${RACKED}) ? ${U} * 44.45 : ${free})`
  return { W, B, H }
}

/** The plates it is screwed to the rails by, when racked: in the plan, the elevations and 3D. */
function ears(H: string) {
  const sides = [-1, 1]
  const at = (s: number) => [`${s} * ${CHASSIS / 2}`, `${s} * ${EARS / 2}`]
  return {
    plan: sides.map((s) => rect(at(s)[0], 'd / 2 - 4', at(s)[1], 'd / 2', { when: RACKED })),
    face: sides.flatMap((s) => [
      floor.rect(at(s)[0], 0, at(s)[1], H, { when: RACKED }),
      ...['8', `${H} - 8`].map((z) => floor.circle(`${s} * ${(CHASSIS + EARS) / 4}`, z, 4.5, { when: RACKED, ...thin })),
    ]),
    solids: sides.map((s) => block(at(s)[0], at(s)[1], 'd / 2 - 4', 'd / 2', 0, H, { when: RACKED, ...metal() })),
  }
}

/** The side of a chassis: its case, the front bezel's lip, and vent slots. */
const chassisSide = (H: string, when?: string) => [
  floor.rect('-d / 2', 0, 'd / 2', H, { when }),
  floor.line('d / 2 - 6', 0, 'd / 2 - 6', H, { when, ...thin }),
  floor.line('-d / 2', `${H} * 0.5`, 'd / 4', `${H} * 0.5`, { when, ...thin }),
  floor.line('d / 8 + i * min(14, d * 0.03)', `${H} * 0.22`, 'd / 8 + i * min(14, d * 0.03)', `${H} * 0.4`, rep(8, { when, ...thin })),
]

/** A power inlet and a fan seen from behind, centred at `x`. */
const fanGrille = (x: E, z: E, r: E, more: More = {}) => [
  floor.circle(x, z, r, more),
  floor.circle(x, z, `(${r}) * 0.35`, { ...more, ...thin }),
  floor.line(`(${x}) - (${r})`, z, `(${x}) + (${r})`, z, { ...more, ...thin }),
  floor.line(x, `(${z}) - (${r})`, x, `(${z}) + (${r})`, { ...more, ...thin }),
]

/** A pictogram in the middle of a device's plan, so that a plan of a network reads at a glance. */
const mark = (name: string, W: string, y: E = 0, size = 0.3) => {
  const s = `(min(${W}, d) * ${size})`
  return GLYPHS[name](pen(s, s, y))
}

/** The columns and rows of drive bays a case of `U` units holds. */
const COLUMNS = `((${RACKED} ? ${U} : ${U}) == 1 ? 8 : 4)`
const ROWS = `(${U} == 1 ? 1 : min(8, floor(${U} * 1.5)))`

function server(): More {
  const TOWER = "rackU < 1 && form == 'Tower'"
  const CASE = "rackU >= 1 || form != 'Tower'"
  const TW = 'max(160, min(300, w * 0.49))'
  const TH = 'max(300, min(650, w * 0.98))'
  const { W, B, H } = sizes(`((${TOWER}) ? ${TH} : ${U} * 44.45)`, `((${TOWER}) ? ${TW} : w)`)
  const tab = ears(`${U} * 44.45`)

  // The bays: their left edge, the width and height of each.
  const x0 = `-(${B}) / 2 + 10`
  const bayW = `((${B}) - 52) / ${COLUMNS}`
  const bayH = `(${H} - 8) / ${ROWS}`
  const count = `${COLUMNS} * ${ROWS}`
  const bx = `${x0} + (i % ${COLUMNS}) * (${bayW})`
  const bz = `4 + floor(i / ${COLUMNS}) * (${bayH})`
  const panel = `(${B}) / 2 - 22`
  const front = [
    // The rack server: its bezel, the drive bays with their handles and lamps, the control strip.
    floor.rect(`-(${B}) / 2`, 0, `(${B}) / 2`, H, { when: CASE }),
    floor.rect(`${bx} + 1.5`, `${bz} + 1.5`, `${bx} + (${bayW}) - 1.5`, `${bz} + (${bayH}) - 1.5`, rep(count, { when: CASE })),
    floor.rect(`${bx} + 4`, `${bz} + 4`, `${bx} + 11`, `${bz} + (${bayH}) - 4`, rep(count, { when: CASE, ...thin })),
    floor.line(`${bx} + 17 + floor(i / (${count})) * 0`, `${bz} + (${bayH}) / 2`, `${bx} + (${bayW}) - 10`, `${bz} + (${bayH}) / 2`, rep(count, { when: CASE, ...thin })),
    floor.circle(`${bx} + (${bayW}) - 7`, `${bz} + 6`, 1.8, rep(count, { when: CASE, ...thin })),
    floor.circle(panel, `${H} - 14`, 7, { when: CASE }),
    floor.circle(panel, `${H} - 14`, 3, { when: CASE, ...thin }),
    floor.circle(panel, `${H} - 29`, 2.5, { when: CASE, ...thin }),
    floor.rect(`${panel} - 8`, 6, `${panel} + 8`, 12, { when: CASE, ...thin }),
    // The tower: a bezel, two 5.25" slots, its button, bays and an intake grille.
    floor.round(`-${TW} / 2`, 14, `${TW} / 2`, TH, 14, { when: TOWER }),
    floor.rect(`-${TW} / 2 + 10`, 30, `${TW} / 2 - 10`, `${TH} - 12`, { when: TOWER, ...thin }),
    floor.rect(`-${TW} / 2 + 20`, `${TH} - 36 - i * 34`, `${TW} / 2 - 20`, `${TH} - 8 - 14 - i * 34`, rep(2, { when: TOWER })),
    floor.circle(0, `${TH} - 96`, 11, { when: TOWER }),
    floor.circle(0, `${TH} - 96`, 5, { when: TOWER, ...thin }),
    floor.rect(`-${TW} / 2 + 24 + i * (${TW} - 48) / 4`, `${TH} * 0.4`, `-${TW} / 2 + 24 + (i + 1) * (${TW} - 48) / 4 - 4`, `${TH} * 0.68`, rep(4, { when: TOWER })),
    floor.line(`-${TW} / 2 + 24`, `45 + i * (${TH} * 0.27) / 8`, `${TW} / 2 - 24`, `45 + i * (${TH} * 0.27) / 8`, rep(9, { when: TOWER, ...thin })),
    ...[-1, 1].map((s) => floor.rect(`${s} * (${TW} / 2 - 24) - 14`, 0, `${s} * (${TW} / 2 - 24) + 14`, 14, { when: TOWER })),
    ...tab.face,
  ]
  const psu = `(${B}) * 0.19`
  const back = [
    floor.rect(`-(${B}) / 2`, 0, `(${B}) / 2`, H, { when: CASE }),
    // Two power supplies, each with its fan and inlet.
    ...[0, 1].flatMap((n) => {
      const a = `(${B}) / 2 - 8 - ${n + 1} * ${psu}`
      const h = `min(${H} - 8, 80)`
      return [
        floor.rect(a, 4, `${a} + ${psu} - 3`, `4 + ${h}`, { when: CASE }),
        ...fanGrille(`${a} + ${psu} * 0.32`, `4 + ${h} / 2`, `min(${psu} * 0.22, ${h} * 0.34)`, { when: CASE }),
        floor.rect(`${a} + ${psu} * 0.62`, `4 + ${h} * 0.3`, `${a} + ${psu} * 0.88`, `4 + ${h} * 0.7`, { when: CASE, ...thin }),
      ]
    }),
    // The chassis fans, then network and management ports.
    ...[0, 1, 2].flatMap((n) => fanGrille(`-(${B}) / 2 + (${B}) * ${0.09 + n * 0.15}`, `min(${H} / 2, 46)`, `min((${B}) * 0.065, ${H} * 0.4, 36)`, { when: CASE })),
    floor.rect(`-(${B}) / 2 + 10 + i * 20`, `${H} - 24`, `-(${B}) / 2 + 26 + i * 20`, `${H} - 8`, rep(4, { when: `(${CASE}) && ${U} >= 2`, ...thin })),
    floor.rect(`-(${B}) / 2 + 12 + i * (${B}) * 0.065`, `${H} * 0.66`, `-(${B}) / 2 + 12 + i * (${B}) * 0.065 + (${B}) * 0.045`, `${H} * 0.9`, rep(6, { when: `(${CASE}) && ${U} >= 3`, ...thin })),
    // The tower from behind: fan, slots, the supply at the bottom.
    floor.round(`-${TW} / 2`, 14, `${TW} / 2`, TH, 10, { when: TOWER }),
    ...fanGrille(0, `${TH} - 76`, `${TW} * 0.27`, { when: TOWER }),
    floor.rect(`-${TW} / 2 + 24`, `${TH} * 0.34 + i * 18`, `${TW} / 2 - 24`, `${TH} * 0.34 + i * 18 + 10`, rep(6, { when: TOWER, ...thin })),
    floor.rect(`-${TW} / 2 + 16`, 30, `${TW} / 2 - 16`, 116, { when: TOWER }),
    ...fanGrille(`-${TW} * 0.14`, 73, 30, { when: TOWER }),
    floor.rect(`${TW} * 0.18`, 58, `${TW} * 0.34`, 88, { when: TOWER, ...thin }),
    ...[-1, 1].map((s) => floor.rect(`${s} * (${TW} / 2 - 24) - 14`, 0, `${s} * (${TW} / 2 - 24) + 14`, 14, { when: TOWER })),
    ...tab.face,
  ]
  const side = [
    ...chassisSide(H, CASE),
    floor.round('-d / 2', 14, 'd / 2', TH, 10, { when: TOWER }),
    floor.rect('-d / 2 + 30', 40, 'd / 2 - 40', `${TH} - 26`, { when: TOWER, radius: 14, ...thin }),
    floor.line('d / 2 - 14', 14, 'd / 2 - 14', TH, { when: TOWER, ...thin }),
    floor.line('d * 0.05 + i * min(16, d * 0.03)', 60, 'd * 0.05 + i * min(16, d * 0.03)', `${TH} * 0.42`, rep(10, { when: TOWER, ...thin })),
    ...['-d / 2 + 20', 'd / 2 - 90'].map((y) => floor.rect(y, 0, `${y} + 70`, 14, { when: TOWER })),
  ]
  const half = `(${B}) / 2`
  const draw = [
    // A rack server from above: case, bezel and bays, the fan wall, two power supplies.
    rect(`-(${B}) / 2`, '-d / 2', half, 'd / 2', { when: CASE }),
    line(`-(${B}) / 2`, 'd / 2 - min(60, d * 0.12)', half, 'd / 2 - min(60, d * 0.12)', { when: CASE }),
    line(`-(${B}) / 2 + i * (${B}) / 4`, 'd / 2 - min(60, d * 0.12)', `-(${B}) / 2 + i * (${B}) / 4`, 'd / 2', rep(4, { when: CASE, ...thin })),
    rect(`-(${B}) / 2 + 6 + i * ((${B}) - 12) / 5`, 'd * 0.08', `-(${B}) / 2 + 6 + (i + 1) * ((${B}) - 12) / 5 - 6`, 'd * 0.08 + min(46, d * 0.1)', rep(5, { when: CASE, ...thin })),
    circle(`-(${B}) / 2 + 3 + (i + 0.5) * ((${B}) - 12) / 5`, 'd * 0.08 + min(46, d * 0.1) / 2', `min(((${B}) - 12) / 12, d * 0.04, 20)`, rep(5, { when: CASE, ...thin })),
    ...[0, 1].map((n) => rect(`${half} - ${n + 1} * (${B}) * 0.19`, '-d / 2', `${half} - ${n} * (${B}) * 0.19`, '-d / 2 + d * 0.28', { when: CASE, ...thin })),
    ...mark('server', B, '-d * 0.14', 0.14).map((s) => ({ ...s, when: CASE })),
    // A tower from above: its case, the front bezel, the vents and the carrying recess.
    rect(`-${TW} / 2`, '-d / 2', `${TW} / 2`, 'd / 2', { when: TOWER }),
    line(`-${TW} / 2`, 'd / 2 - 30', `${TW} / 2`, 'd / 2 - 30', { when: TOWER }),
    rect(`-${TW} * 0.25`, 'd / 2 - 90', `${TW} * 0.25`, 'd / 2 - 60', { when: TOWER, radius: 12, ...thin }),
    line(`-${TW} * 0.3`, '-d * 0.3 + i * d * 0.04', `${TW} * 0.3`, '-d * 0.3 + i * d * 0.04', rep(7, { when: TOWER, ...thin })),
    ...tab.plan,
  ]
  const solids: Solid[] = [
    block(`-(${B}) / 2`, half, '-d / 2 + 4', 'd / 2 - 4', 0, H, { when: CASE }),
    // Drive bays standing out of the bezel, each with its handle.
    block(`${bx} + 1.5`, `${bx} + (${bayW}) - 1.5`, 'd / 2 - 4', 'd / 2 - 1', `${bz} + 1.5`, `${bz} + (${bayH}) - 1.5`, rep(count, { when: CASE, ...dark() })),
    block(`${bx} + 4`, `${bx} + 11`, 'd / 2 - 1', 'd / 2', `${bz} + 4`, `${bz} + (${bayH}) - 4`, rep(count, { when: CASE, ...metal() })),
    block(`${panel} - 7`, `${panel} + 7`, 'd / 2 - 4', 'd / 2', `${H} - 21`, `${H} - 7`, { when: CASE, ...metal() }),
    // From behind: power supplies and fan grilles.
    ...[0, 1].map((n) => block(`${half} - 8 - ${n + 1} * ${psu}`, `${half} - 11 - ${n} * ${psu}`, '-d / 2', '-d / 2 + 4', 4, `4 + min(${H} - 8, 80)`, { when: CASE, ...metal() })),
    ...[0, 1, 2].map((n) => {
      const x = `-(${B}) / 2 + (${B}) * ${0.09 + n * 0.15}`
      const r = `min((${B}) * 0.065, ${H} * 0.4, 36)`
      return block(`${x} - ${r}`, `${x} + ${r}`, '-d / 2 + 2', '-d / 2 + 4', `min(${H} / 2, 46) - ${r}`, `min(${H} / 2, 46) + ${r}`, { when: CASE, ...dark() })
    }),
    // The tower.
    block(`-${TW} / 2`, `${TW} / 2`, '-d / 2', 'd / 2 - 8', 14, TH, { when: TOWER, radius: 12 }),
    block(`-${TW} / 2 + 10`, `${TW} / 2 - 10`, 'd / 2 - 8', 'd / 2 - 4', 30, `${TH} - 12`, { when: TOWER }),
    block(`-${TW} / 2 + 20`, `${TW} / 2 - 20`, 'd / 2 - 4', 'd / 2 - 1', `${TH} - 36 - i * 34`, `${TH} - 22 - i * 34`, rep(2, { when: TOWER, ...metal() })),
    block(-10, 10, 'd / 2 - 4', 'd / 2', `${TH} - 106`, `${TH} - 86`, { when: TOWER, ...metal() }),
    block(`-${TW} / 2 + 24 + i * (${TW} - 48) / 4`, `-${TW} / 2 + 20 + (i + 1) * (${TW} - 48) / 4`, 'd / 2 - 4', 'd / 2 - 1', `${TH} * 0.4`, `${TH} * 0.68`, rep(4, { when: TOWER, ...dark() })),
    block(`-${TW} / 2 + 24`, `${TW} / 2 - 24`, 'd / 2 - 4', 'd / 2 - 2', `45 + i * (${TH} * 0.27) / 8`, `45 + i * (${TH} * 0.27) / 8 + 5`, rep(9, { when: TOWER, ...dark() })),
    ...[-1, 1].flatMap((s) => ['-d / 2 + 20', 'd / 2 - 90'].map((y) => block(`${s} * (${TW} / 2 - 24) - 14`, `${s} * (${TW} / 2 - 24) + 14`, y, `${y} + 70`, 0, 14, { when: TOWER, ...dark() }))),
    ...tab.solids,
  ]
  return { height: H, draw, front, back, side, solids }
}

function nas(): More {
  const DESK = 'rackU < 1'
  const { W, B, H } = sizes(180)
  const tab = ears(`${U} * 44.45`)
  const cols = `(${U} == 1 ? 4 : 4)`
  const rows = `(${U} == 1 ? 1 : min(8, floor(${U} * 1.5)))`
  const count = `${cols} * ${rows}`
  const bayW = `((${B}) - 52) / ${cols}`
  const bayH = `(${H} - 8) / ${rows}`
  const bx = `-(${B}) / 2 + 10 + (i % ${cols}) * (${bayW})`
  const bz = `4 + floor(i / ${cols}) * (${bayH})`
  // The desktop case: four upright trays.
  const tray = `(w - 36) / 4`
  const tx = `-w / 2 + 18 + i * ${tray}`
  const front = [
    floor.round('-w / 2', 8, 'w / 2', H, 'min(14, w / 12)', { when: DESK }),
    floor.rect(`${tx} + 2`, 42, `${tx} + ${tray} - 2`, `${H} - 14`, rep(4, { when: DESK })),
    floor.rect(`${tx} + ${tray} * 0.25`, `${H} - 40`, `${tx} + ${tray} * 0.75`, `${H} - 24`, rep(4, { when: DESK, ...thin })),
    floor.circle(`${tx} + ${tray} * 0.5`, 58, 'min(6, w / 40)', rep(4, { when: DESK, ...thin })),
    floor.circle(`-w / 2 + 28 + i * 16`, 26, 3, rep(5, { when: DESK, ...thin })),
    floor.circle('w / 2 - 30', 26, 8, { when: DESK }),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 32) - 16`, 0, `${s} * (w / 2 - 32) + 16`, 8, { when: DESK })),
    floor.rect(`-(${B}) / 2`, 0, `(${B}) / 2`, H, { when: RACKED }),
    floor.rect(`${bx} + 1.5`, `${bz} + 1.5`, `${bx} + (${bayW}) - 1.5`, `${bz} + (${bayH}) - 1.5`, rep(count, { when: RACKED })),
    floor.rect(`${bx} + 4`, `${bz} + 4`, `${bx} + 11`, `${bz} + (${bayH}) - 4`, rep(count, { when: RACKED, ...thin })),
    floor.circle(`${bx} + (${bayW}) - 7`, `${bz} + 6`, 1.8, rep(count, { when: RACKED, ...thin })),
    floor.circle(`(${B}) / 2 - 22`, `${H} - 14`, 7, { when: RACKED }),
    floor.circle(`(${B}) / 2 - 22`, `${H} - 30`, 2.5, { when: RACKED, ...thin }),
    ...tab.face,
  ]
  const back = [
    floor.round('-w / 2', 8, 'w / 2', H, 'min(14, w / 12)', { when: DESK }),
    ...fanGrille(0, `8 + (${H} - 8) * 0.62`, `min(w * 0.27, ${H} * 0.3)`, { when: DESK }),
    floor.rect('-w / 2 + 16 + i * 26', 20, '-w / 2 + 36 + i * 26', 38, rep(4, { when: DESK, ...thin })),
    floor.rect('w / 2 - 44', 18, 'w / 2 - 16', 40, { when: DESK }),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 32) - 16`, 0, `${s} * (w / 2 - 32) + 16`, 8, { when: DESK })),
    floor.rect(`-(${B}) / 2`, 0, `(${B}) / 2`, H, { when: RACKED }),
    ...[0, 1, 2].flatMap((n) => fanGrille(`-(${B}) * ${0.32 - n * 0.18}`, `${H} / 2`, `min(${H} * 0.4, 34)`, { when: RACKED })),
    floor.rect(`(${B}) / 2 - 130`, 6, `(${B}) / 2 - 12`, `${H} - 6`, { when: RACKED }),
    floor.rect(`(${B}) / 2 - 116`, `${H} * 0.3`, `(${B}) / 2 - 84`, `${H} * 0.7`, { when: RACKED, ...thin }),
    ...tab.face,
  ]
  const side = [
    floor.round('-d / 2', 8, 'd / 2', H, 'min(14, d / 12)', { when: DESK }),
    floor.line('-d * 0.25 + i * d * 0.05', `${H} * 0.3`, '-d * 0.25 + i * d * 0.05', `${H} * 0.75`, rep(11, { when: DESK, ...thin })),
    ...['-d / 2 + 16', 'd / 2 - 48'].map((y) => floor.rect(y, 0, `${y} + 32`, 8, { when: DESK })),
    ...chassisSide(H, RACKED),
  ]
  const draw = [
    rect('-w / 2', '-d / 2', 'w / 2', 'd / 2', { when: DESK, radius: 'min(14, w / 12)' }),
    line('-w / 2 + 18 + i * (w - 36) / 4', 'd / 2 - d * 0.3', '-w / 2 + 18 + i * (w - 36) / 4', 'd / 2', rep(5, { when: DESK, ...thin })),
    line('-w / 2', 'd / 2 - d * 0.3', 'w / 2', 'd / 2 - d * 0.3', { when: DESK, ...thin }),
    ...mark('nas', 'w', '-d * 0.14', 0.24).map((s) => ({ ...s, when: DESK })),
    rect(`-(${B}) / 2`, '-d / 2', `(${B}) / 2`, 'd / 2', { when: RACKED }),
    line(`-(${B}) / 2`, 'd / 2 - d * 0.3', `(${B}) / 2`, 'd / 2 - d * 0.3', { when: RACKED }),
    line(`-(${B}) / 2 + i * (${B}) / 4`, 'd / 2 - d * 0.3', `-(${B}) / 2 + i * (${B}) / 4`, 'd / 2', rep(4, { when: RACKED, ...thin })),
    ...mark('nas', B, '-d * 0.14', 0.24).map((s) => ({ ...s, when: RACKED })),
    ...tab.plan,
  ]
  const solids: Solid[] = [
    block('-w / 2', 'w / 2', '-d / 2', 'd / 2 - 5', 8, H, { when: DESK, radius: 'min(14, w / 12)' }),
    block(`${tx} + 2`, `${tx} + ${tray} - 2`, 'd / 2 - 5', 'd / 2 - 2', 42, `${H} - 14`, rep(4, { when: DESK, ...dark() })),
    block(`${tx} + ${tray} * 0.25`, `${tx} + ${tray} * 0.75`, 'd / 2 - 2', 'd / 2', `${H} - 40`, `${H} - 24`, rep(4, { when: DESK, ...metal() })),
    block('w / 2 - 38', 'w / 2 - 22', 'd / 2 - 5', 'd / 2', 18, 34, { when: DESK, ...metal() }),
    ...[-1, 1].flatMap((s) => ['-d / 2 + 16', 'd / 2 - 48'].map((y) => block(`${s} * (w / 2 - 32) - 16`, `${s} * (w / 2 - 32) + 16`, y, `${y} + 32`, 0, 8, { when: DESK, ...dark() }))),
    block(`-(${B}) / 2`, `(${B}) / 2`, '-d / 2', 'd / 2 - 4', 0, H, { when: RACKED }),
    block(`${bx} + 1.5`, `${bx} + (${bayW}) - 1.5`, 'd / 2 - 4', 'd / 2 - 1', `${bz} + 1.5`, `${bz} + (${bayH}) - 1.5`, rep(count, { when: RACKED, ...dark() })),
    block(`${bx} + 4`, `${bx} + 11`, 'd / 2 - 1', 'd / 2', `${bz} + 4`, `${bz} + (${bayH}) - 4`, rep(count, { when: RACKED, ...metal() })),
    ...tab.solids,
  ]
  return { height: H, draw, front, back, side, solids }
}

/** A flat 19" device (switch, router, recorder): its case, its ears, what its front carries (`face`), its back. */
function flat(free: E, face: { front: Shape[]; back: Shape[]; solids: Solid[]; plan: Shape[] }): More {
  const { B, H } = sizes(free)
  const tab = ears(`${U} * 44.45`)
  const half = `(${B}) / 2`
  return {
    height: H,
    draw: [rect(`-(${B}) / 2`, '-d / 2', half, 'd / 2'), line(`-(${B}) / 2`, 'd / 2 - min(35, d * 0.15)', half, 'd / 2 - min(35, d * 0.15)'), ...face.plan, ...tab.plan],
    front: [floor.rect(`-(${B}) / 2`, 0, half, H), ...face.front, ...tab.face],
    back: [floor.rect(`-(${B}) / 2`, 0, half, H), ...face.back, ...tab.face],
    side: chassisSide(H),
    solids: [block(`-(${B}) / 2`, half, '-d / 2', 'd / 2 - 3', 0, H), ...face.solids, ...tab.solids],
  }
}

/** What is at the back of a flat device: a power inlet, two fan grilles. */
function rear(free: E): Shape[] {
  const { B, H } = sizes(free)
  return [
    floor.rect(`(${B}) / 2 - 50`, `${H} * 0.2`, `(${B}) / 2 - 16`, `${H} * 0.8`),
    floor.line(`(${B}) / 2 - 42`, `${H} * 0.5`, `(${B}) / 2 - 24`, `${H} * 0.5`, thin),
    ...[0, 1].flatMap((n) => fanGrille(`-(${B}) / 2 + 40 + ${n} * min(60, (${B}) * 0.16)`, `${H} / 2`, `min(${H} * 0.36, (${B}) * 0.06)`)),
  ]
}

function switches(): More {
  const { B, H } = sizes(44)
  const P = 'max(1, min(floor(ports), 48))'
  const rows = `(${P} > 12 ? 2 : 1)`
  const cols = `ceil(${P} / ${rows})`
  const x0 = `-(${B}) / 2 + (${B}) * 0.15`
  const cell = `((${B}) * 0.67 / ${cols})`
  const x = `${x0} + (i % ${cols} + 0.5) * ${cell}`
  const pw = `min(${cell} * 0.82, 17)`
  const ph = `min(${H} * 0.3, 14)`
  const z = `(${rows} == 2 ? (floor(i / ${cols}) == 0 ? ${H} * 0.56 : ${H} * 0.14) : ${H} * 0.34)`
  const lcd = `-(${B}) / 2 + (${B}) * 0.035`
  const sfp = `(${B}) / 2 - (${B}) * 0.13`
  const front = [
    floor.rect(lcd, `${H} * 0.3`, `${lcd} + (${B}) * 0.065`, `${H} * 0.72`),
    floor.rect(`${x} - ${pw} / 2`, z, `${x} + ${pw} / 2`, `${z} + ${ph}`, rep(P)),
    floor.line(`${x} - ${pw} / 4`, `${z} + ${ph} * 0.75`, `${x} + ${pw} / 4`, `${z} + ${ph} * 0.75`, rep(P, thin)),
    ...[0, 1].flatMap((col) => [0.56, 0.14].map((at) => floor.rect(`${sfp} + ${col} * (${B}) * 0.055`, `${H} * ${at}`, `${sfp} + ${col} * (${B}) * 0.055 + (${B}) * 0.042`, `${H} * ${at} + ${ph}`))),
  ]
  const solids: Solid[] = [
    block(lcd, `${lcd} + (${B}) * 0.065`, 'd / 2 - 3', 'd / 2', `${H} * 0.3`, `${H} * 0.72`, dark()),
    block(`${x} - ${pw} / 2`, `${x} + ${pw} / 2`, 'd / 2 - 3', 'd / 2', z, `${z} + ${ph}`, rep(P, dark())),
    block(sfp, `${sfp} + (${B}) * 0.097`, 'd / 2 - 3', 'd / 2 - 1', `${H} * 0.14`, `${H} * 0.86`, metal()),
  ]
  const plan = [
    line(`-(${B}) * 0.34 + i * (${B}) * 0.062`, 'd / 2 - min(35, d * 0.15)', `-(${B}) * 0.34 + i * (${B}) * 0.062`, 'd / 2', rep(12, thin)),
    line('-' + `(${B}) * 0.25 + i * (${B}) * 0.05`, '-d / 2 + d * 0.06', '-' + `(${B}) * 0.25 + i * (${B}) * 0.05`, '-d / 2 + d * 0.18', rep(11, thin)),
    ...mark('switch', B, '-d * 0.04', 0.42).slice(8),
  ]
  return flat(44, { front, back: rear(44), solids, plan })
}

function router(): More {
  const { B, H } = sizes(44)
  const screen = `-(${B}) / 2 + (${B}) * 0.05`
  const size = `min(${H} * 0.7, (${B}) * 0.075)`
  const lan = `-(${B}) * 0.22 + (i % 4) * (${B}) * 0.05`
  const lanZ = `(floor(i / 4) == 0 ? ${H} * 0.56 : ${H} * 0.14)`
  const ph = `min(${H} * 0.3, 14)`
  const front = [
    floor.round(screen, `(${H} - ${size}) / 2`, `${screen} + ${size}`, `(${H} + ${size}) / 2`, 4),
    floor.rect(lan, lanZ, `${lan} + (${B}) * 0.038`, `${lanZ} + ${ph}`, rep(8)),
    floor.rect(`(${B}) * 0.02`, `${H} * 0.14`, `(${B}) * 0.064`, `${H} * 0.14 + ${ph}`),
    floor.rect(`(${B}) * 0.02`, `${H} * 0.56`, `(${B}) * 0.064`, `${H} * 0.56 + ${ph}`),
    floor.rect(`(${B}) * 0.16`, `${H} * 0.18`, `(${B}) * 0.44`, `${H} * 0.82`),
    floor.line(`(${B}) * 0.2`, `${H} * 0.5`, `(${B}) * 0.34`, `${H} * 0.5`, thin),
    floor.circle(`(${B}) * 0.4`, `${H} * 0.5`, 3, thin),
  ]
  const solids: Solid[] = [
    block(screen, `${screen} + ${size}`, 'd / 2 - 3', 'd / 2', `(${H} - ${size}) / 2`, `(${H} + ${size}) / 2`, dark()),
    block(lan, `${lan} + (${B}) * 0.038`, 'd / 2 - 3', 'd / 2', lanZ, `${lanZ} + ${ph}`, rep(8, dark())),
    block(`(${B}) * 0.02`, `(${B}) * 0.064`, 'd / 2 - 3', 'd / 2 - 1', `${H} * 0.14`, `${H} * 0.86`, metal()),
    block(`(${B}) * 0.16`, `(${B}) * 0.44`, 'd / 2 - 3', 'd / 2 - 1', `${H} * 0.18`, `${H} * 0.82`, metal()),
  ]
  const plan = [
    rect(`-(${B}) / 2 + (${B}) * 0.05`, 'd / 2 - min(35, d * 0.15)', `-(${B}) / 2 + (${B}) * 0.125`, 'd / 2', thin),
    line(`-(${B}) * 0.22 + i * (${B}) * 0.05`, 'd / 2 - min(35, d * 0.15)', `-(${B}) * 0.22 + i * (${B}) * 0.05`, 'd / 2', rep(5, thin)),
    ...mark('router', B, '-d * 0.08', 0.28),
  ]
  return flat(44, { front, back: rear(44), solids, plan })
}

function recorder(): More {
  const { B, H } = sizes(44)
  const bayW = `(${B}) * 0.19`
  const bx = `-(${B}) / 2 + (${B}) * 0.03 + i * ${bayW}`
  const front = [
    floor.rect(`${bx} + 2`, `${H} * 0.12`, `${bx} + ${bayW} - 2`, `${H} * 0.88`, rep(4)),
    floor.rect(`${bx} + 5`, `${H} * 0.24`, `${bx} + 13`, `${H} * 0.76`, rep(4, thin)),
    floor.circle(`${bx} + ${bayW} - 10`, `${H} * 0.3`, 2, rep(4, thin)),
    floor.rect(`(${B}) * 0.33`, `${H} * 0.25`, `(${B}) * 0.43`, `${H} * 0.75`),
    floor.circle(`(${B}) * 0.465`, `${H} * 0.5`, 4),
  ]
  const solids: Solid[] = [
    block(`${bx} + 2`, `${bx} + ${bayW} - 2`, 'd / 2 - 3', 'd / 2 - 1', `${H} * 0.12`, `${H} * 0.88`, rep(4, dark())),
    block(`${bx} + 5`, `${bx} + 13`, 'd / 2 - 1', 'd / 2', `${H} * 0.24`, `${H} * 0.76`, rep(4, metal())),
    block(`(${B}) * 0.33`, `(${B}) * 0.43`, 'd / 2 - 3', 'd / 2', `${H} * 0.25`, `${H} * 0.75`, dark()),
  ]
  const plan = [
    line(`-(${B}) * 0.47 + i * (${B}) * 0.19`, 'd / 2 - min(35, d * 0.15)', `-(${B}) * 0.47 + i * (${B}) * 0.19`, 'd / 2', rep(5, thin)),
    ...mark('nvr', B, '-d * 0.08', 0.28),
  ]
  return flat(44, { front, back: rear(44), solids, plan })
}

function patchPanel(): More {
  const { B, H } = sizes(44)
  const P = 'max(1, min(floor(ports), 48))'
  const rows = `(${P} > 24 ? 2 : 1)`
  const cols = `ceil(${P} / ${rows})`
  const cell = `((${B}) * 0.9 / ${cols})`
  const x = `-(${B}) * 0.45 + (i % ${cols} + 0.5) * ${cell}`
  const pw = `min(${cell} * 0.76, 15)`
  const ph = `min(${H} * 0.3, 14)`
  const z = `(${rows} == 2 ? (floor(i / ${cols}) == 0 ? ${H} * 0.52 : ${H} * 0.1) : ${H} * 0.22)`
  const tab = ears(`${U} * 44.45`)
  const half = `(${B}) / 2`
  const plate = 'd / 2 - min(20, d * 0.2)'
  return {
    height: H,
    draw: [
      rect(`-(${B}) / 2`, plate, half, 'd / 2'),
      // Its ports, and the bar at the back the cables are tied to, on two arms.
      circle(x, 'd / 2 - min(10, d * 0.1)', `min(${cell} * 0.3, d * 0.06)`, rep(`${cols}`, thin)),
      ...[-1, 1].map((s) => rect(`${s} * (${half} - 4)`, '-d / 2', `${s} * (${half} - 14)`, plate, thin)),
      rect(`-(${B}) / 2 + 4`, '-d / 2', `${half} - 4`, '-d / 2 + 12', thin),
      line(`-(${B}) * 0.4 + i * (${B}) * 0.16`, plate, `-(${B}) * 0.4 + i * (${B}) * 0.16`, '-d / 2 + 12', rep(6, { dash: [6, 4], ...thin })),
      ...tab.plan,
    ],
    front: [
      floor.rect(`-(${B}) / 2`, 0, half, H),
      floor.rect(`${x} - ${pw} / 2`, z, `${x} + ${pw} / 2`, `${z} + ${ph}`, rep(P)),
      floor.rect(`${x} - ${pw} / 2`, `${z} + ${ph} + 2`, `${x} + ${pw} / 2`, `${z} + ${ph} + min(${H} * 0.14, 7)`, rep(P, thin)),
      floor.line(`-(${B}) * 0.45 + i * (${B}) * 0.225`, `${H} * 0.04`, `-(${B}) * 0.45 + i * (${B}) * 0.225`, `${H} * 0.96`, rep(5, thin)),
      ...tab.face,
    ],
    back: [
      floor.rect(`-(${B}) / 2`, 0, half, H),
      floor.rect(`${x} - ${pw} / 2`, `${H} * 0.3`, `${x} + ${pw} / 2`, `${H} * 0.75`, rep(`${cols}`, thin)),
      floor.line(`-(${B}) / 2`, `${H} * 0.18`, half, `${H} * 0.18`),
      ...tab.face,
    ],
    side: [floor.rect(plate, 0, 'd / 2', H), floor.rect('-d / 2', `${H} * 0.35`, plate, `${H} * 0.55`), floor.rect('-d / 2', `${H} * 0.2`, '-d / 2 + 12', `${H} * 0.7`, thin)],
    solids: [
      block(`-(${B}) / 2`, half, plate, 'd / 2 - 2', 0, H),
      block(`${x} - ${pw} / 2`, `${x} + ${pw} / 2`, 'd / 2 - 2', 'd / 2', z, `${z} + ${ph}`, rep(P, dark())),
      ...[-1, 1].map((s) => block(`${s} * (${half} - 14)`, `${s} * (${half} - 4)`, '-d / 2', plate, `${H} * 0.35`, `${H} * 0.55`, metal())),
      block(`-(${B}) / 2 + 4`, `${half} - 4`, '-d / 2', '-d / 2 + 12', `${H} * 0.35`, `${H} * 0.55`, metal()),
      ...tab.solids,
    ],
  }
}

function pdu(): More {
  const { B, H } = sizes(44)
  const N = 'max(1, min(floor(outlets), 16))'
  const cell = `((${B}) * 0.74 / ${N})`
  const x = `-(${B}) * 0.3 + (i + 0.5) * ${cell}`
  const s = `min(${cell} * 0.8, ${H} * 0.74, 34)`
  const tab = ears(`${U} * 44.45`)
  const half = `(${B}) / 2`
  const rocker = [`-(${B}) * 0.45`, `-(${B}) * 0.37`]
  return {
    height: H,
    draw: [
      rect(`-(${B}) / 2`, '-d / 2', half, 'd / 2'),
      // Its sockets along the front half, the switch at one end.
      circle(x, 'd * 0.12', `min(${cell} * 0.36, d * 0.24)`, rep(N)),
      rect(rocker[0], '-d * 0.12', rocker[1], 'd * 0.36', thin),
      line(`-(${B}) / 2`, '-d * 0.28', half, '-d * 0.28', thin),
      ...tab.plan,
    ],
    front: [
      floor.rect(`-(${B}) / 2`, 0, half, H),
      floor.rect(rocker[0], `${H} * 0.25`, rocker[1], `${H} * 0.75`),
      floor.line(`-(${B}) * 0.41`, `${H} * 0.5`, `-(${B}) * 0.41`, `${H} * 0.7`, thin),
      floor.round(`${x} - ${s} / 2`, `(${H} - ${s}) / 2`, `${x} + ${s} / 2`, `(${H} + ${s}) / 2`, `${s} * 0.2`, rep(N)),
      ...[-1, 1].map((k) => floor.line(`${x} + ${k} * ${s} * 0.18`, `${H} / 2`, `${x} + ${k} * ${s} * 0.18`, `${H} / 2 + ${s} * 0.26`, rep(N, thin))),
      floor.circle(x, `${H} / 2 - ${s} * 0.2`, `${s} * 0.08`, rep(N, thin)),
      ...tab.face,
    ],
    back: [floor.rect(`-(${B}) / 2`, 0, half, H), floor.circle(`(${B}) / 2 - 35`, `${H} / 2`, `min(${H} * 0.3, 12)`), floor.circle(`(${B}) / 2 - 35`, `${H} / 2`, `min(${H} * 0.15, 6)`, thin), ...tab.face],
    side: [floor.rect('-d / 2', 0, 'd / 2', H), floor.line('d / 2 - 6', 0, 'd / 2 - 6', H, thin)],
    solids: [
      block(`-(${B}) / 2`, half, '-d / 2', 'd / 2 - 3', 0, H),
      block(rocker[0], rocker[1], 'd / 2 - 3', 'd / 2', `${H} * 0.25`, `${H} * 0.75`, metal()),
      block(`${x} - ${s} / 2`, `${x} + ${s} / 2`, 'd / 2 - 3', 'd / 2 - 1', `(${H} - ${s}) / 2`, `(${H} + ${s}) / 2`, rep(N, dark())),
      ...tab.solids,
    ],
  }
}

function ups(): More {
  const TOWER = 'rackU < 1'
  const { B, H } = sizes(250)
  const tab = ears(`${U} * 44.45`)
  const half = `(${B}) / 2`
  const front = [
    floor.round('-w / 2', 8, 'w / 2', H, 'min(20, w / 8)', { when: TOWER }),
    floor.rect('-w * 0.3', 150, 'w * 0.3', 215, { when: TOWER }),
    floor.rect('-w * 0.25', 158, 'w * 0.25', 207, { when: TOWER, ...thin }),
    floor.rect('-w * 0.2 + i * w * 0.075', 168, '-w * 0.2 + i * w * 0.075 + w * 0.045', 196, rep(5, { when: TOWER, ...thin })),
    floor.circle(0, 122, 'min(14, w * 0.09)', { when: TOWER }),
    floor.line(0, 122, 0, 134, { when: TOWER, ...thin }),
    floor.line('-w * 0.34', '28 + i * 11', 'w * 0.34', '28 + i * 11', rep(6, { when: TOWER, ...thin })),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 28) - 16`, 0, `${s} * (w / 2 - 28) + 16`, 8, { when: TOWER })),
    // Racked: the battery door with its vents, the screen and its buttons.
    floor.rect(`-(${B}) / 2`, 0, half, H, { when: RACKED }),
    floor.line(`(${B}) * 0.06`, 0, `(${B}) * 0.06`, H, { when: RACKED }),
    floor.line(`(${B}) * 0.1 + i * (${B}) * 0.022`, `${H} * 0.2`, `(${B}) * 0.1 + i * (${B}) * 0.022`, `${H} * 0.8`, rep(17, { when: RACKED, ...thin })),
    floor.rect(`-(${B}) * 0.38`, `${H} * 0.28`, `-(${B}) * 0.16`, `${H} * 0.78`, { when: RACKED }),
    floor.circle(`-(${B}) * 0.1 + i * (${B}) * 0.045`, `${H} * 0.5`, 6, rep(3, { when: RACKED })),
    ...tab.face,
  ]
  const back = [
    floor.round('-w / 2', 8, 'w / 2', H, 'min(20, w / 8)', { when: TOWER }),
    ...fanGrille(0, 195, 'min(34, w * 0.2)', { when: TOWER }),
    floor.rect('-w * 0.36 + (i % 2) * w * 0.42', '34 + floor(i / 2) * 36', '-w * 0.36 + (i % 2) * w * 0.42 + w * 0.3', '62 + floor(i / 2) * 36', rep(6, { when: TOWER })),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 28) - 16`, 0, `${s} * (w / 2 - 28) + 16`, 8, { when: TOWER })),
    floor.rect(`-(${B}) / 2`, 0, half, H, { when: RACKED }),
    floor.round(`-(${B}) * 0.44 + i * (${B}) * 0.085`, `${H} * 0.28`, `-(${B}) * 0.44 + i * (${B}) * 0.085 + (${B}) * 0.065`, `${H} * 0.72`, 4, rep(6, { when: RACKED })),
    ...fanGrille(`(${B}) * 0.3`, `${H} / 2`, `min(${H} * 0.36, 30)`, { when: RACKED }),
    ...tab.face,
  ]
  const side = [
    floor.round('-d / 2', 8, 'd / 2', H, 'min(20, d / 16)', { when: TOWER }),
    floor.line('d / 2 - 22', 8, 'd / 2 - 22', H, { when: TOWER, ...thin }),
    floor.line('-d * 0.38 + i * d * 0.035', 40, '-d * 0.38 + i * d * 0.035', 110, rep(9, { when: TOWER, ...thin })),
    ...['-d / 2 + 20', 'd / 2 - 70'].map((y) => floor.rect(y, 0, `${y} + 50`, 8, { when: TOWER })),
    ...chassisSide(H, RACKED),
  ]
  const draw = [
    rect('-w / 2', '-d / 2', 'w / 2', 'd / 2', { when: TOWER, radius: 'min(20, w / 8)' }),
    line('-w / 2', 'd / 2 - 25', 'w / 2', 'd / 2 - 25', { when: TOWER }),
    line('-w * 0.3', '-d * 0.36 + i * d * 0.045', 'w * 0.3', '-d * 0.36 + i * d * 0.045', rep(5, { when: TOWER, ...thin })),
    ...mark('ups', 'w', 'd * 0.1', 0.32).map((s) => ({ ...s, when: TOWER })),
    rect(`-(${B}) / 2`, '-d / 2', half, 'd / 2', { when: RACKED }),
    line(`-(${B}) / 2`, 'd / 2 - 35', half, 'd / 2 - 35', { when: RACKED }),
    ...mark('ups', B, 0, 0.28).map((s) => ({ ...s, when: RACKED })),
    ...tab.plan,
  ]
  const solids: Solid[] = [
    block('-w / 2', 'w / 2', '-d / 2', 'd / 2 - 3', 8, H, { when: TOWER, radius: 'min(20, w / 8)' }),
    block('-w * 0.3', 'w * 0.3', 'd / 2 - 3', 'd / 2 - 1', 150, 215, { when: TOWER, ...dark() }),
    block(-14, 14, 'd / 2 - 3', 'd / 2', 108, 136, { when: TOWER, ...metal() }),
    block('-w * 0.34', 'w * 0.34', 'd / 2 - 3', 'd / 2 - 2', '28 + i * 11', '33 + i * 11', rep(6, { when: TOWER, ...dark() })),
    ...[-1, 1].flatMap((s) => ['-d / 2 + 20', 'd / 2 - 70'].map((y) => block(`${s} * (w / 2 - 28) - 16`, `${s} * (w / 2 - 28) + 16`, y, `${y} + 50`, 0, 8, { when: TOWER, ...dark() }))),
    block(`-(${B}) / 2`, half, '-d / 2', 'd / 2 - 3', 0, H, { when: RACKED }),
    block(`-(${B}) * 0.38`, `-(${B}) * 0.16`, 'd / 2 - 3', 'd / 2 - 1', `${H} * 0.28`, `${H} * 0.78`, { when: RACKED, ...dark() }),
    block(`(${B}) * 0.1 + i * (${B}) * 0.044`, `(${B}) * 0.1 + i * (${B}) * 0.044 + (${B}) * 0.018`, 'd / 2 - 3', 'd / 2 - 1', `${H} * 0.2`, `${H} * 0.8`, rep(8, { when: RACKED, ...dark() })),
    ...tab.solids,
  ]
  return { height: H, draw, front, back, side, solids }
}

// ---------------------------------------------------------------------------- air conditioning and heating

/**
 * A window unit: its back on the room's face of the wall at Y 0, `inside` of it in the room, the
 * rest through the window. Indoors, the outlet with its louvres on top, the intake grille under it
 * and the controls beside the outlet; outdoors, the casing with vented sides and the condenser coil.
 */
function windowAc(): More {
  const F = 'max(0, inside)'
  const B = 'min(0, inside - d)'
  /** Where the front panel starts, and the face its outlet is set back to. */
  const P = `(${F} - max(12, min(34, ${F})))`
  const R = `(${P} + 4)`
  const CW = 'min(120, w * 0.22)'
  const x0 = '-w / 2 + 24'
  const x1 = `w / 2 - ${CW} - 34`
  const cx = `w / 2 - ${CW} - 18`
  const el = elevation(200)
  const front = [
    el.round('-w / 2', 0, 'w / 2', 400, 12),
    // The outlet, its blades and vanes.
    el.rect(x0, 244, x1, 368),
    el.line(x0, '262 + i * 34', x1, '262 + i * 34', rep(3)),
    el.line(`${x0} + (i + 0.5) * (${x1} - (${x0})) / 6`, 244, `${x0} + (i + 0.5) * (${x1} - (${x0})) / 6`, 368, rep(6, thin)),
    // The controls: a screen, buttons, the remote's eye.
    el.round(cx, 244, 'w / 2 - 18', 368, 6),
    el.rect(`${cx} + 10`, 322, 'w / 2 - 28', 356, thin),
    el.circle(`${cx} + ${CW} * 0.3`, '296 - floor(i / 2) * 30', 8, rep(1, thin)),
    el.circle(`${cx} + ${CW} * (0.3 + 0.4 * (i % 2))`, '296 - floor(i / 2) * 30', 8, rep(4, thin)),
    // The intake grille.
    el.round('-w / 2 + 24', 28, 'w / 2 - 24', 214, 8),
    el.line('-w / 2 + 34', '44 + i * 18', 'w / 2 - 34', '44 + i * 18', rep(10, thin)),
    ...[-1, 1].map((s) => el.line(`${s} * w / 6`, 28, `${s} * w / 6`, 214, thin)),
    el.line('-w / 2', 228, 'w / 2', 228),
  ]
  const side = [
    // Outdoors: the casing, its side vents, the coil at its back.
    el.rect(B, 8, P, 392),
    el.line(`${B} + 28`, '70 + i * 26', `${B} + 28 + (-(${B})) * 0.55`, '70 + i * 26', rep(10, thin)),
    el.line(`${B} + 14`, 8, `${B} + 14`, 392, thin),
    el.line(`${B}`, '24 + i * 16', `${B} + 14`, '24 + i * 16', rep(23, thin)),
    // The wall's face, and the front panel in the room.
    el.line(0, 0, 0, 400, { dash: [6, 4], ...thin }),
    el.rect(P, 0, F, 400),
    el.line(`${F} - 12`, 228, F, 228, thin),
  ]
  const draw = [
    rect('-w / 2 + 8', B, 'w / 2 - 8', P),
    rect('-w / 2', P, 'w / 2', F),
    // The wall's face.
    line('-w / 2 + 8', 0, 'w / 2 - 8', 0, { dash: [6, 4], ...thin }),
    // The condenser coil at the back, the vents down the sides, the fan and the compressor.
    line('-w / 2 + 8', `${B} + 30`, 'w / 2 - 8', `${B} + 30`, thin),
    line('-w / 2 + 24 + i * (w - 48) / 18', `${B} + 4`, '-w / 2 + 24 + i * (w - 48) / 18', `${B} + 26`, rep(19, thin)),
    ...[-1, 1].map((s) => line(`${s} * (w / 2 - 8)`, `${B} + 56 + i * 24`, `${s} * (w / 2 - 34)`, `${B} + 56 + i * 24`, rep(`max(0, min(8, floor((-(${B}) - 80) / 24)))`, thin))),
    circle('-w * 0.12', `${B} / 2`, `min(w * 0.17, max(1, -(${B}) - 70) / 2)`, { when: `-(${B}) > 110`, dash: [6, 4], ...thin }),
    circle('w * 0.24', `${B} / 2`, `min(w * 0.09, max(1, -(${B}) - 70) / 2)`, { when: `-(${B}) > 110`, dash: [6, 4], ...thin }),
    // The louvres of the outlet, and the cooled air into the room.
    line(x0, `${F} - 10`, x1, `${F} - 10`, thin),
    ...[-0.22, 0, 0.22].map((at) => path([[`w * ${at} - 26`, `max(4, ${F} - 74)`], [`w * ${at}`, `max(30, ${F} - 44)`], [`w * ${at} + 26`, `max(4, ${F} - 74)`]], { when: `${F} >= 90` })),
  ]
  const solids: Solid[] = [
    // The casing through the window.
    block('-w / 2 + 8', 'w / 2 - 8', `${B} + 8`, P, 8, 392),
    // Condenser coil and its fins.
    block('-w / 2 + 26', 'w / 2 - 26', `${B} + 4`, `${B} + 8`, 30, 370, dark()),
    block('-w / 2 + 26', 'w / 2 - 26', B, `${B} + 4`, '44 + i * 34', '50 + i * 34', rep(10, metal())),
    // Vents down both sides outdoors.
    ...[-1, 1].map((s) => block(`${s} * (w / 2 - 8)`, `${s} * (w / 2 - 6)`, `${B} + 40`, `${B} + 40 + (-(${B})) * 0.55`, '70 + i * 40', '86 + i * 40', rep(8, dark()))),
    // The front panel: below the outlet, above it, either side, the outlet set back in it.
    block('-w / 2', 'w / 2', P, R, 0, 400),
    block('-w / 2', 'w / 2', R, F, 0, 244),
    block('-w / 2', 'w / 2', R, F, 368, 400),
    block('-w / 2', x0, R, F, 244, 368),
    block(x1, 'w / 2', R, F, 244, 368),
    block(x0, x1, R, `${R} + 3`, 244, 368, dark()),
    vanes(x0, x1, `${R} + 3`, 22, 246, 366, 6, metal()),
    blades(`${x0} + 3`, `${x1} - 3`, `${F} - 8`, 16, 260, 34, 3),
    // Intake grille slats.
    block('-w / 2 + 28', 'w / 2 - 28', F, `${F} + 1`, 34, 208, dark()),
    block('-w / 2 + 28', 'w / 2 - 28', `${F} + 1`, `${F} + 3`, '42 + i * 18', '49 + i * 18', rep(9)),
    // Controls.
    block(`${cx} + 10`, 'w / 2 - 28', F, `${F} + 2`, 322, 356, dark()),
    block(`${cx} + ${CW} * (0.3 + 0.4 * (i % 2)) - 7`, `${cx} + ${CW} * (0.3 + 0.4 * (i % 2)) + 7`, F, `${F} + 3`, '289 - floor(i / 2) * 30', '303 - floor(i / 2) * 30', rep(4, metal())),
  ]
  return { draw, front, side, solids }
}

/** An upright unit on castors: louvres at the top front, controls on top, grilles down its sides, and at the back its hose or its exhaust grille. */
function portableAc(): More {
  const HOSE = "exhaust == 'Hose to outside'"
  const ROOM = "exhaust != 'Hose to outside'"
  /** The back of the casing: in from the back of the whole where the hose comes out. */
  const BK = `((${HOSE}) ? -d / 2 + min(110, d * 0.26) : -d / 2)`
  const H = 750
  const R = 'min(60, w * 0.14, d * 0.14)'
  const r = 'min(75, w * 0.19)'
  const zc = 500
  const out = 'w / 2 - max(50, w * 0.13)'
  const front = [
    floor.round('-w / 2', 38, 'w / 2', H, R),
    floor.rect(`-(${out})`, 590, out, 690),
    floor.line(`-(${out})`, '612 + i * 28', out, '612 + i * 28', rep(3)),
    floor.line('-w / 2', 712, 'w / 2', 712, thin),
    floor.line('-w / 2', 545, 'w / 2', 545, thin),
    floor.circle(0, 500, 4, thin),
    floor.line('-w * 0.2', 90, 'w * 0.2', 90, thin),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 55) - 22`, 0, `${s} * (w / 2 - 55) + 22`, 38, { radius: 14 })),
  ]
  const side = [
    floor.round(BK, 38, 'd / 2', H, R),
    floor.rect(`${BK} * 0.6`, 100, 'd * 0.28', 420, { radius: 12 }),
    floor.line(`${BK} * 0.6 + 8`, '125 + i * 28', 'd * 0.28 - 8', '125 + i * 28', rep(11, thin)),
    floor.line(BK, 712, 'd / 2', 712, thin),
    // The hose, its ribs and its collar.
    floor.rect('-d / 2', `${zc} - ${r}`, BK, `${zc} + ${r}`, { when: HOSE }),
    floor.line(`-d / 2 + (i + 1) * (${BK} + d / 2) / 7`, `${zc} - ${r}`, `-d / 2 + (i + 1) * (${BK} + d / 2) / 7`, `${zc} + ${r}`, rep(6, { when: HOSE, ...thin })),
    floor.rect(`${BK} - 16`, `${zc} - ${r} - 14`, BK, `${zc} + ${r} + 14`, { when: HOSE }),
    ...['d / 2 - 92', `${BK} + 45`].map((y) => floor.rect(y, 0, `${y} + 46`, 38, { radius: 14 })),
  ]
  const back = [
    floor.round('-w / 2', 38, 'w / 2', H, R),
    floor.rect(`-${r} - 18`, `${zc} - ${r} - 14`, `${r} + 18`, `${zc} + ${r} + 14`, { when: HOSE, radius: 12 }),
    floor.circle(0, zc, r, { when: HOSE }),
    floor.circle(0, zc, `${r} - 12`, { when: HOSE, ...thin }),
    floor.rect('-w * 0.36', 430, 'w * 0.36', 660, { when: ROOM, radius: 10 }),
    floor.line('-w * 0.32', '450 + i * 24', 'w * 0.32', '450 + i * 24', rep(9, { when: ROOM, ...thin })),
    floor.rect('-w * 0.36', 110, 'w * 0.36', 340, { radius: 10 }),
    floor.line('-w * 0.32', '132 + i * 22', 'w * 0.32', '132 + i * 22', rep(10, thin)),
    floor.circle(0, 72, 11, thin),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 55) - 22`, 0, `${s} * (w / 2 - 55) + 22`, 38, { radius: 14 })),
  ]
  const draw = [
    rect('-w / 2', BK, 'w / 2', 'd / 2', { radius: R }),
    // The control panel on top, the louvres along the front, the air out of them.
    rect('-w * 0.28', 'd / 2 - d * 0.36', 'w * 0.28', 'd / 2 - d * 0.14', { radius: 10, ...thin }),
    circle('-w * 0.16 + i * w * 0.16', 'd / 2 - d * 0.25', 'min(9, w * 0.025)', rep(3, thin)),
    line(`-(${out})`, 'd / 2 - 18', out, 'd / 2 - 18', thin),
    ...[-1, 1].map((s) => line(`${s} * (w / 2 - 14)`, `${BK} + d * 0.25`, `${s} * (w / 2 - 14)`, 'd / 2 - d * 0.3', thin)),
    ...GLYPHS.windowac(pen('min(w, d) * 0.2', 'min(w, d) * 0.2', `${BK} + d * 0.22`)).slice(0, 3),
    // The hose out of the back.
    rect(`-${r}`, '-d / 2', r, BK, { when: HOSE }),
    line(`-${r}`, `-d / 2 + (i + 1) * (${BK} + d / 2) / 6`, r, `-d / 2 + (i + 1) * (${BK} + d / 2) / 6`, rep(5, { when: HOSE, ...thin })),
    line('-w * 0.3', '-d / 2 + 10 + i * 12', 'w * 0.3', '-d / 2 + 10 + i * 12', rep(3, { when: ROOM, ...thin })),
  ]
  const solids: Solid[] = [
    ...[-1, 1].flatMap((s) => ['d / 2 - 92', `${BK} + 45`].map((y) => block(`${s} * (w / 2 - 55) - 22`, `${s} * (w / 2 - 55) + 22`, y, `${y} + 46`, 0, 38, dark()))),
    block('-w / 2', 'w / 2', BK, 'd / 2', 38, 712, { radius: R }),
    block('-w / 2 + 6', 'w / 2 - 6', `${BK} + 6`, 'd / 2 - 6', 712, H - 4, { radius: R }),
    block('-w * 0.28', 'w * 0.28', 'd / 2 - d * 0.36', 'd / 2 - d * 0.14', H - 4, H, dark()),
    // Outlet and louvres.
    block(`-(${out})`, out, 'd / 2', 'd / 2 + 3', 590, 690, dark()),
    vanes(`-(${out})`, out, 'd / 2 + 3', 8, 592, 688, 6, metal()),
    blades(`-(${out}) + 3`, `${out} - 3`, 'd / 2 + 2', 18, 604, 28, 3),
    // Side grilles.
    ...[-1, 1].flatMap((s) => [
      block(`${s} * w / 2`, `${s} * (w / 2 + 1)`, `${BK} * 0.6`, 'd * 0.28', 100, 420, dark()),
      block(`${s} * (w / 2 + 1)`, `${s} * (w / 2 + 3)`, `${BK} * 0.6`, 'd * 0.28', '120 + i * 42', '138 + i * 42', rep(7)),
    ]),
    // The exhaust: a hose on its collar, or a grille.
    block(`-${r} - 16`, `${r} + 16`, `${BK} - 12`, BK, `${zc} - ${r} - 12`, `${zc} + ${r} + 12`, { when: HOSE, ...metal() }),
    ...roundAlongY(0, zc, r, '-d / 2', `${BK} - 12`, { when: HOSE }),
    block('-w * 0.36', 'w * 0.36', '-d / 2', '-d / 2 + 2', 430, 660, { when: ROOM, ...dark() }),
  ]
  return { draw, front, side, back, solids }
}

/** A small electric heater on two feet: a grille of louvres in front, its dial and handle on top. */
function heater(): More {
  const H = 'max(1, 500)'
  const R = 'min(40, d * 0.2)'
  const x = 'w / 2 - min(40, w * 0.09)'
  const front = [
    floor.round('-w / 2', 28, 'w / 2', 462, 24),
    floor.round(`-(${x})`, 90, x, 390, 10),
    floor.line(`-(${x})`, '118 + i * 50', x, '118 + i * 50', rep(6)),
    ...[-1, 0, 1].map((k) => floor.line(`${k} * w * 0.2`, 90, `${k} * w * 0.2`, 390, thin)),
    floor.circle('w / 2 - 55', 427, 16),
    floor.line('w / 2 - 55', 427, 'w / 2 - 46', 436, thin),
    floor.circle('w / 2 - 105', 427, 7, thin),
    floor.round('-w * 0.22', 462, 'w * 0.22', 500, 16),
    floor.round('-w * 0.17', 462, 'w * 0.17', 484, 8, thin),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 55) - 25`, 0, `${s} * (w / 2 - 55) + 25`, 28)),
  ]
  const side = [
    floor.round('-d * 0.4', 28, 'd * 0.4', 462, 30),
    floor.line('-d * 0.25', '130 + i * 40', 'd * 0.25', '130 + i * 40', rep(6, thin)),
    floor.round('-d * 0.12', 462, 'd * 0.12', 500, 10),
    floor.rect('-d / 2', 0, 'd / 2', 28, { radius: 10 }),
  ]
  const back = [
    floor.round('-w / 2', 28, 'w / 2', 462, 24),
    floor.line(`-(${x})`, '110 + i * 32', x, '110 + i * 32', rep(8, thin)),
    floor.round('-w * 0.22', 462, 'w * 0.22', 500, 16),
    floor.circle('-w * 0.28', 60, 10, thin),
    ...[-1, 1].map((s) => floor.rect(`${s} * (w / 2 - 55) - 25`, 0, `${s} * (w / 2 - 55) + 25`, 28)),
  ]
  const draw = [
    rect('-w / 2', '-d * 0.4', 'w / 2', 'd * 0.4', { radius: R }),
    // Feet front to back, the grille along the front, the handle, and the flame of a heater.
    ...[-1, 1].flatMap((s) => [rect(`${s} * (w / 2 - 80)`, '-d / 2', `${s} * (w / 2 - 30)`, '-d * 0.4'), rect(`${s} * (w / 2 - 80)`, 'd * 0.4', `${s} * (w / 2 - 30)`, 'd / 2')]),
    line(`-(${x})`, 'd * 0.4 - 16', x, 'd * 0.4 - 16', thin),
    rect('-w * 0.22', '-d * 0.3', 'w * 0.22', '-d * 0.18', { radius: 6, ...thin }),
    ...GLYPHS.heater(pen('min(w * 0.24, d * 0.32)', 'd * 0.3', 'd * 0.06')),
  ]
  const solids: Solid[] = [
    ...[-1, 1].map((s) => block(`${s} * (w / 2 - 80)`, `${s} * (w / 2 - 30)`, '-d / 2', 'd / 2', 0, 28, metal())),
    block('-w / 2', 'w / 2', '-d * 0.4', 'd * 0.4 - 14', 28, 462, { radius: R }),
    // The rim round the grille, the dark inside it, its vanes and blades.
    block('-w / 2', 'w / 2', 'd * 0.4 - 14', 'd * 0.4', 28, 90),
    block('-w / 2', 'w / 2', 'd * 0.4 - 14', 'd * 0.4', 390, 462),
    block('-w / 2', `-(${x})`, 'd * 0.4 - 14', 'd * 0.4', 90, 390),
    block(x, 'w / 2', 'd * 0.4 - 14', 'd * 0.4', 90, 390),
    block(`-(${x})`, x, 'd * 0.4 - 14', 'd * 0.4 - 10', 90, 390, dark()),
    vanes(`-(${x})`, x, 'd * 0.4 - 10', 8, 92, 388, 5, metal()),
    blades(`-(${x}) + 3`, `${x} - 3`, 'd * 0.4 - 8', 16, 112, 50, 6, metal()),
    // Handle and dial.
    ...[-1, 1].map((s) => block(`${s} * w * 0.22`, `${s} * w * 0.17`, '-d * 0.12', 'd * 0.12', 462, 484)),
    block('-w * 0.22', 'w * 0.22', '-d * 0.12', 'd * 0.12', 484, 500),
    disc('w / 2 - 55', 'd * 0.4 + 3', 14, 5, 413, 441, dark()),
  ]
  return { height: H, draw, front, side, back, solids }
}

/** A central air handler: a plinth, the blower section with its filter slot, the coil above it, and the supply collar on top. */
function airHandler(): More {
  const F = 'd / 2 - min(36, d * 0.08)'
  const collar = 1320
  const front = [
    floor.rect('-w / 2', 0, 'w / 2', collar),
    floor.rect('-w * 0.36', collar, 'w * 0.36', 1400),
    floor.line('-w * 0.36', 1380, 'w * 0.36', 1380, thin),
    floor.line('-w / 2', 70, 'w / 2', 70),
    // Filter slot with its pull, two access panels with their screws and handles.
    floor.rect('-w / 2 + 30', 110, 'w / 2 - 30', 230),
    floor.line('-w * 0.1', 170, 'w * 0.1', 170),
    floor.rect('-w / 2 + 25', 270, 'w / 2 - 25', 760, { radius: 8 }),
    floor.rect('-w / 2 + 25', 810, 'w / 2 - 25', 1285, { radius: 8 }),
    floor.line('-w * 0.28', '330 + i * 28', 'w * 0.28', '330 + i * 28', rep(7, thin)),
    ...[270, 760, 810, 1285].flatMap((z, i) => [-1, 1].map((s) => floor.circle(`${s} * (w / 2 - 45)`, z + (i % 2 ? -20 : 20), 6, thin))),
    ...[560, 1045].map((z) => floor.rect('-w * 0.1', z, 'w * 0.1', z + 30, { radius: 10 })),
    floor.rect('-w * 0.2', 1140, 'w * 0.2', 1220, thin),
    // Refrigerant lines and the condensate drain.
    floor.circle('w / 2 - 70', 880, 13),
    floor.circle('w / 2 - 70', 930, 9),
    floor.circle('-w / 2 + 70', 850, 10),
  ]
  const side = [
    floor.rect('-d / 2', 0, F, collar),
    floor.rect('-d * 0.36', collar, 'd * 0.22', 1400),
    floor.line('-d / 2', 70, F, 70, thin),
    floor.line('-d / 2', 785, F, 785),
    floor.rect('-d / 4', 1000, 'd / 8', 1150, thin),
    floor.rect(F, 867, 'd / 2', 893),
    floor.rect(F, 921, 'd / 2', 939),
    floor.rect(F, 840, 'd / 2', 860),
  ]
  const back = [
    floor.rect('-w / 2', 0, 'w / 2', collar),
    floor.rect('-w * 0.36', collar, 'w * 0.36', 1400),
    floor.line('-w / 2', 70, 'w / 2', 70),
    floor.line('-w / 2', 785, 'w / 2', 785),
    ...[110, 745, 825, 1280].flatMap((z) => [-1, 1].map((s) => floor.circle(`${s} * (w / 2 - 30)`, z, 6, thin))),
  ]
  const draw = [
    rect('-w / 2', '-d / 2', 'w / 2', F),
    // The supply collar on top, the blower under it, the pipes out of the front.
    rect('-w * 0.36', '-d * 0.36', 'w * 0.36', 'd * 0.22', thin),
    circle(0, '-d * 0.07', 'min(w, d) * 0.22', { dash: [6, 4], ...thin }),
    ...[0, 120, 240].map((a) => line(`min(w, d) * ${(0.04 * Math.cos((a * Math.PI) / 180)).toFixed(4)}`, `-d * 0.07 + min(w, d) * ${(0.04 * Math.sin((a * Math.PI) / 180)).toFixed(4)}`, `min(w, d) * ${(0.2 * Math.cos((a * Math.PI) / 180)).toFixed(4)}`, `-d * 0.07 + min(w, d) * ${(0.2 * Math.sin((a * Math.PI) / 180)).toFixed(4)}`, thin)),
    ...[['w / 2 - 70', 13], ['-w / 2 + 70', 10]].map(([x, r]) => rect(`${x} - ${r}`, F, `${x} + ${r}`, 'd / 2', thin)),
    line('-w / 2', `${F} - 14`, 'w / 2', `${F} - 14`, thin),
  ]
  const solids: Solid[] = [
    block('-w / 2 + 12', 'w / 2 - 12', '-d / 2 + 12', `${F} - 12`, 0, 70, dark()),
    block('-w / 2', 'w / 2', '-d / 2', F, 70, 780),
    block('-w / 2 + 6', 'w / 2 - 6', '-d / 2 + 6', `${F} - 6`, 780, 790, dark()),
    block('-w / 2', 'w / 2', '-d / 2', F, 790, collar),
    // Supply collar: a flange of four sheet-metal sides.
    ...['-d * 0.36', 'd * 0.22 - 12'].map((y) => block('-w * 0.36', 'w * 0.36', y, `${y} + 12`, collar, 1400, metal())),
    ...[-1, 1].map((s) => block(`${s} * w * 0.36`, `${s} * (w * 0.36 - 12)`, '-d * 0.36 + 12', 'd * 0.22 - 12', collar, 1400, metal())),
    block('-w * 0.36 + 12', 'w * 0.36 - 12', '-d * 0.36 + 12', 'd * 0.22 - 12', collar, collar + 2, dark()),
    block('-w / 2 + 30', 'w / 2 - 30', F, `${F} + 3`, 110, 230, metal()),
    block('-w * 0.1', 'w * 0.1', `${F} + 3`, `${F} + 14`, 160, 180, dark()),
    ...[560, 1045].map((z) => block('-w * 0.1', 'w * 0.1', F, `${F} + 14`, z, z + 30, dark())),
    ...[['w / 2 - 70', 13, 880], ['w / 2 - 70', 9, 930], ['-w / 2 + 70', 10, 850]].map(([x, r, z]) => block(`${x} - ${r}`, `${x} + ${r}`, F, 'd / 2', (z as number) - (r as number), (z as number) + (r as number), metal())),
  ]
  return { draw, front, side, back, solids }
}

/** A dehumidifier on castors: the bucket in its lower front, the controls and the outlet grille on top, the intake behind. */
function dehumidifier(): More {
  const R = 'min(50, w * 0.14, d * 0.14)'
  const front = [
    floor.round('-w / 2', 30, 'w / 2', 600, R),
    floor.rect('-w * 0.38', 55, 'w * 0.38', 270, { radius: 14 }),
    floor.rect('-w * 0.16', 225, 'w * 0.16', 250, { radius: 10 }),
    floor.rect('-w * 0.04', 90, 'w * 0.04', 195, { radius: 8 }),
    floor.line('-w * 0.04', 130, 'w * 0.04', 130, thin),
    floor.line('-w / 2', 555, 'w / 2', 555, thin),
    floor.line('-w * 0.3', '390 + i * 28', 'w * 0.3', '390 + i * 28', rep(5, thin)),
    ...[-1, 1].map((s) => floor.circle(`${s} * (w / 2 - 45)`, 15, 15)),
  ]
  const side = [
    floor.round('-d / 2', 30, 'd / 2', 600, R),
    floor.line('-d / 2', 555, 'd / 2', 555, thin),
    floor.rect('-d * 0.16', 440, 'd * 0.16', 475, { radius: 16 }),
    floor.line('d / 2 - d * 0.22', 55, 'd / 2 - d * 0.22', 270, thin),
    ...[-1, 1].map((s) => floor.circle(`${s} * (d / 2 - 45)`, 15, 15)),
  ]
  const back = [
    floor.round('-w / 2', 30, 'w / 2', 600, R),
    floor.rect('-w * 0.38', 130, 'w * 0.38', 500, { radius: 12 }),
    floor.line('-w * 0.34', '155 + i * 24', 'w * 0.34', '155 + i * 24', rep(14, thin)),
    floor.circle(0, 82, 12),
    ...[-1, 1].map((s) => floor.circle(`${s} * (w / 2 - 45)`, 15, 15)),
  ]
  const draw = [
    rect('-w / 2', '-d / 2', 'w / 2', 'd / 2', { radius: R }),
    // The controls at the back of the top, the outlet grille at its front, the drop that says it dries.
    rect('-w * 0.34', '-d * 0.38', 'w * 0.34', '-d * 0.18', { radius: 10, ...thin }),
    line('-w * 0.34', 'd * 0.14 + i * d * 0.07', 'w * 0.34', 'd * 0.14 + i * d * 0.07', rep(4, thin)),
    ...GLYPHS.dehumidifier(pen('min(w, d) * 0.2', 'min(w, d) * 0.2', '-d * 0.03')).slice(0, 2),
  ]
  const solids: Solid[] = [
    ...[-1, 1].flatMap((s) => [-1, 1].map((k) => block(`${s} * (w / 2 - 60)`, `${s} * (w / 2 - 30)`, `${k} * (d / 2 - 60)`, `${k} * (d / 2 - 30)`, 0, 30, dark()))),
    block('-w / 2', 'w / 2', '-d / 2', 'd / 2 - 8', 30, 555, { radius: R }),
    // The bucket, its grip and its water window.
    // The dark seam round the bucket, and the bucket in it.
    block('-w * 0.38 - 4', 'w * 0.38 + 4', 'd / 2 - 8', 'd / 2 - 5', 51, 274, dark()),
    block('-w * 0.38', 'w * 0.38', 'd / 2 - 5', 'd / 2 - 3', 55, 270),
    block('-w * 0.16', 'w * 0.16', 'd / 2 - 3', 'd / 2', 225, 250, dark()),
    block('-w * 0.04', 'w * 0.04', 'd / 2 - 3', 'd / 2', 90, 195, { finish: 'glass' }),
    block('-w / 2 + 5', 'w / 2 - 5', '-d / 2 + 5', 'd / 2 - 13', 555, 590, { radius: R }),
    block('-w * 0.34', 'w * 0.34', '-d * 0.38', '-d * 0.18', 590, 600, dark()),
    block('-w * 0.34', 'w * 0.34', 'd * 0.12', 'd * 0.4', 590, 592, dark()),
    block('-w * 0.34', 'w * 0.34', 'd * 0.14 + i * d * 0.07', 'd * 0.14 + i * d * 0.07 + d * 0.025', 592, 600, rep(4)),
    block('-w * 0.38', 'w * 0.38', '-d / 2 - 2', '-d / 2', 130, 500, dark()),
  ]
  return { draw, front, side, back, solids }
}

// ---------------------------------------------------------------------------- on the ceiling

/** The frame of a vent and the dark duct behind it; heights from the ceiling (0), downward. */
const FRAME = 'max(8, min(30, w * 0.09, d * 0.11))'
const ventFrame: Solid[] = [
  block('-w / 2', 'w / 2', '-d / 2', `-d / 2 + ${FRAME}`, -14, 0),
  block('-w / 2', 'w / 2', `d / 2 - ${FRAME}`, 'd / 2', -14, 0),
  block('-w / 2', `-w / 2 + ${FRAME}`, `-d / 2 + ${FRAME}`, `d / 2 - ${FRAME}`, -14, 0),
  block(`w / 2 - ${FRAME}`, 'w / 2', `-d / 2 + ${FRAME}`, `d / 2 - ${FRAME}`, -14, 0),
  block(`-w / 2 + ${FRAME}`, `w / 2 - ${FRAME}`, `-d / 2 + ${FRAME}`, `d / 2 - ${FRAME}`, -2, 0, dark()),
]
const ventPlan: Shape[] = [rect('-w / 2', '-d / 2', 'w / 2', 'd / 2'), rect(`-w / 2 + ${FRAME}`, `-d / 2 + ${FRAME}`, `w / 2 - ${FRAME}`, `d / 2 - ${FRAME}`, thin)]

/** A supply register: blades turned as `louverUp` says (positive toward its own -Y), vanes behind them as `louverSide` says. */
function supplyVent(): More {
  const n = `max(2, min(12, floor((d - 2 * ${FRAME}) / 30)))`
  const step = `((d - 2 * ${FRAME}) / ${n})`
  const y = `-d / 2 + ${FRAME} + (i + 0.5) * ${step}`
  const shift = `14 * ${tan(UP)}`
  const at = (by: string): [E, E][] => [[`-w / 2 + ${FRAME}`, `${y} - 1.25 - ${by}`], [`w / 2 - ${FRAME}`, `${y} - 1.25 - ${by}`], [`w / 2 - ${FRAME}`, `${y} + 1.25 - ${by}`], [`-w / 2 + ${FRAME}`, `${y} + 1.25 - ${by}`]]
  const x = `-w / 2 + ${FRAME} + (i + 1) * (w - 2 * ${FRAME}) / 4`
  const lean = `6 * ${tan(SIDE)}`
  const vane = (by: string): [E, E][] => [[`${x} - 1.25 + ${by}`, `-d / 2 + ${FRAME}`], [`${x} + 1.25 + ${by}`, `-d / 2 + ${FRAME}`], [`${x} + 1.25 + ${by}`, `d / 2 - ${FRAME}`], [`${x} - 1.25 + ${by}`, `d / 2 - ${FRAME}`]]
  return {
    draw: [
      ...ventPlan,
      // The diagonals of a supply diffuser.
      line(`-w / 2 + ${FRAME}`, `-d / 2 + ${FRAME}`, `w / 2 - ${FRAME}`, `d / 2 - ${FRAME}`),
      line(`-w / 2 + ${FRAME}`, `d / 2 - ${FRAME}`, `w / 2 - ${FRAME}`, `-d / 2 + ${FRAME}`),
    ],
    solids: [
      ...ventFrame,
      // The outline at a blade's lower edge is shifted toward -Y for a positive angle: the way the air goes.
      { path: at(shift), upper: at('0'), bottom: -16, top: -2, repeat: { count: n, as: 'i' } },
      { path: vane(lean), upper: vane('0'), bottom: -8, top: -2, repeat: { count: 3, as: 'i' }, finish: 'metal' },
    ],
  }
}

/** A return grille: straight slats, set at a fixed angle. */
function returnVent(): More {
  const n = `max(2, min(20, floor((d - 2 * ${FRAME}) / 24)))`
  const step = `((d - 2 * ${FRAME}) / ${n})`
  const y = `-d / 2 + ${FRAME} + (i + 0.5) * ${step}`
  const at = (by: number): [E, E][] => [[`-w / 2 + ${FRAME}`, `${y} - 1.25 - ${by}`], [`w / 2 - ${FRAME}`, `${y} - 1.25 - ${by}`], [`w / 2 - ${FRAME}`, `${y} + 1.25 - ${by}`], [`-w / 2 + ${FRAME}`, `${y} + 1.25 - ${by}`]]
  return {
    draw: [...ventPlan, line(`-w / 2 + ${FRAME}`, y, `w / 2 - ${FRAME}`, y, rep(n, thin)), line(`-w / 2 + ${FRAME}`, `d / 2 - ${FRAME}`, `w / 2 - ${FRAME}`, `-d / 2 + ${FRAME}`)],
    solids: [...ventFrame, { path: at(6), upper: at(0), bottom: -13, top: -3, repeat: { count: n, as: 'i' } }],
  }
}

/** A ceiling fan of five pitched blades on a downrod: a sweep of 1300 mm, its drop 300 mm. */
function ceilingFan(): More {
  const blade: [number, number][] = [[125, -40], [330, -68], [590, -74], [642, -48], [648, 0], [628, 52], [560, 68], [300, 66], [125, 40]]
  const turned = blade.map(([u, v]): [E, E] => [`${u} * cos(i * 72 + 18) - ${v} * sin(i * 72 + 18)`, `${u} * sin(i * 72 + 18) + ${v} * cos(i * 72 + 18)`])
  // Pitched about its own length: each corner as high as it is far to one side, all in one plane.
  const height = (by: number) => blade.map(([, v]) => Math.round((by + v * 0.2) * 10) / 10)
  const iron = ([[90, -22], [175, -30], [175, 30], [90, 22]] as [number, number][]).map(([u, v]): [E, E] => [`${u} * cos(i * 72 + 18) - ${v} * sin(i * 72 + 18)`, `${u} * sin(i * 72 + 18) + ${v} * cos(i * 72 + 18)`])
  return {
    draw: [
      circle(0, 0, 650, { dash: [6, 4], ...thin }),
      circle(0, 0, 115),
      circle(0, 0, 40, thin),
      closed(turned, { repeat: { count: 5, as: 'i' } }),
      closed(iron, { repeat: { count: 5, as: 'i' }, ...thin }),
    ],
    solids: [
      disc(0, 0, 75, 75, -18, 0),
      disc(0, 0, 45, 45, -45, -18),
      disc(0, 0, 14, 14, -180, -45, metal()),
      // The motor: a rounded drum.
      disc(0, 0, 60, 60, -200, -180),
      disc(0, 0, 115, 115, -225, -200),
      disc(0, 0, 115, 115, -250, -225, metal()),
      disc(0, 0, 95, 95, -272, -250),
      disc(0, 0, 62, 62, -300, -272),
      { path: iron, bottom: -246, top: -238, repeat: { count: 5, as: 'i' }, finish: 'metal' },
      { path: turned, bottom: -250, top: -224, bottoms: height(-246), tops: height(-238), repeat: { count: 5, as: 'i' } },
    ],
  }
}

export const MODELS: Record<string, Record<string, unknown>> = {
  'tech.rack': rack(),
  'tech.server': server(),
  'tech.nas': nas(),
  'tech.switch': switches(),
  'tech.router': router(),
  'tech.nvr': recorder(),
  'tech.patchpanel': patchPanel(),
  'tech.pdu': pdu(),
  'tech.ups': ups(),
  'tech.windowac': windowAc(),
  'tech.portableac': portableAc(),
  'tech.heater': heater(),
  'tech.airhandler': airHandler(),
  'tech.dehumidifier': dehumidifier(),
  'tech.supplyvent': supplyVent(),
  'tech.returnvent': returnVent(),
  'tech.ceilingfan': ceilingFan(),
}
