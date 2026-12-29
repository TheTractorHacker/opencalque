/**
 * The small devices (cameras, sensors, smart home, access, power, cabling), laid over what
 * `build.ts` makes of them as `models.ts` is. Most are made of parts: one part gives its slab in 3D
 * and its outline in each elevation, so the views cannot disagree. Their plan symbols are the
 * pictograms of `glyphs.ts`. Sizes are a drawing's proportions, not a product's; a wall or ceiling
 * device is drawn nearer its real size than the symbol that stands for it on the plan.
 */
import { block, dark, disc, elevation, fine, metal, rep, roundAlongY } from './models'
import type { Shape } from './glyphs'

type Solid = Record<string, unknown>
type View = 'front' | 'side' | 'back'
/** Something drawn: its slabs, and in each elevation its shapes and how near the viewer it comes. */
interface Part {
  solids: Solid[]
  views: Record<View, { near: number; span: [number, number, number, number]; shapes: (at: ReturnType<typeof elevation>) => Shape[] }>
}

const views = (x: [number, number], y: [number, number], z: [number, number], shapes: (view: View) => (at: ReturnType<typeof elevation>) => Shape[]): Part['views'] => ({
  front: { near: y[1], span: [...x, ...z], shapes: shapes('front') },
  side: { near: x[1], span: [...y, ...z], shapes: shapes('side') },
  back: { near: -y[0], span: [...x, ...z], shapes: shapes('back') },
})

/** A box, its upright corners (or, seen from in front, its corners) rounded by `radius`. */
function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, more: { finish?: string; radius?: number } = {}): Part {
  const { radius, finish } = more
  return {
    solids: [block(x0, x1, y0, y1, z0, z1, { ...(finish ? { finish } : {}), ...(radius ? { radius } : {}) })],
    views: views([x0, x1], [y0, y1], [z0, z1], (view) => (at) => [view === 'side' ? at.rect(y0, z0, y1, z1) : at.rect(x0, z0, x1, z1, radius ? { radius } : {})]),
  }
}

/** A round thing standing up: a puck, a pot. */
function puck(x: number, y: number, r: number, z0: number, z1: number, finish?: string): Part {
  return {
    solids: [disc(x, y, r, r, z0, z1, finish ? { finish } : {})],
    views: views([x - r, x + r], [y - r, y + r], [z0, z1], (view) => (at) => [view === 'side' ? at.rect(y - r, z0, y + r, z1) : at.rect(x - r, z0, x + r, z1)]),
  }
}

/** A round thing pointing to the front: a lens, a barrel, a cable gland, a plug. */
function barrel(x: number, z: number, r: number, y0: number, y1: number, finish?: string): Part {
  return {
    solids: roundAlongY(x, z, r, y0, y1, finish ? { finish } : {}),
    views: views([x - r, x + r], [y0, y1], [z - r, z + r], (view) => (at) => [view === 'side' ? at.rect(y0, z - r, y1, z + r) : at.circle(x, z, r)]),
  }
}

/** Lines drawn on a face, over every part. */
type Marks = Partial<Record<View, (at: ReturnType<typeof elevation>) => Shape[]>>

/** Whether one outline in an elevation (across from, to, up from, to) takes in another. */
const covers = (a: number[], b: number[]) => a[0] <= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] >= b[3]

/** An object's elevations and solids from its parts: `zero` is where the underside is drawn, `from` which views it has. */
function model(parts: Part[], zero: number, from: View[], marks: Marks = {}) {
  const at = elevation(zero)
  const drawn = Object.fromEntries(
    // Elevations draw lines only: what a nearer part covers altogether is left out, not painted over.
    from.map((view) => {
      const seen = parts.filter((p) => !parts.some((q) => q.views[view].near > p.views[view].near && covers(q.views[view].span, p.views[view].span)))
      return [view, seen.sort((a, b) => a.views[view].near - b.views[view].near).flatMap((p) => p.views[view].shapes(at)).concat(marks[view]?.(at) ?? [])]
    }),
  )
  return { ...drawn, solids: parts.flatMap((p) => p.solids) }
}

/** On a wall: its back at Y 0, `height` the device's own, its parts placed about the middle of it. */
const onWall = (height: number, parts: (c: number) => Part[], marks: (c: number) => Marks = () => ({})) =>
  model(parts(height / 2), height / 2, ['front', 'side'], marks(height / 2))
/** Standing free: front, side and back. */
const free = (parts: Part[], marks: Marks = {}) => model(parts, 0, ['front', 'side', 'back'], marks)
/** Hung from the ceiling (0), downward: only 3D draws it, and the plan. */
const hung = (...parts: Part[]) => ({ solids: parts.flatMap((p) => p.solids) })

/** A dome or a ball: slices of discs, each `[radius, bottom, top]`. */
const stack = (slices: [number, number, number][], finish?: string): Part[] => slices.map(([r, z0, z1]) => puck(0, 0, r, z0, z1, finish))
/** A quarter round hanging below `top`, `r` across its root and `deep` down. */
const domeBelow = (r: number, top: number, deep: number): [number, number, number][] =>
  [0, 1, 2, 3, 4].map((i) => [Math.round(r * Math.cos((i * Math.PI) / 11)), Math.round(top - deep * Math.sin(((i + 1) * Math.PI) / 10)), Math.round(top - deep * Math.sin((i * Math.PI) / 10))])

/** A row of lamps or keys on a front face. */
const dots = (xs: number[], zs: number[], r: number) => (at: ReturnType<typeof elevation>) => zs.flatMap((z) => xs.map((x) => at.circle(x, z, r, fine())))

// ---------------------------------------------------------------------------- the ones that stretch

/** A home battery: a tall cabinet on a plinth, a status strip on its door, its conduit box on top. */
function battery() {
  const at = elevation(0)
  const face = (lamps: boolean) => [
    at.rect('-w / 2 + 30', 0, 'w / 2 - 30', 60),
    at.round('-w / 2', 60, 'w / 2', 900, 24),
    ...(lamps
      ? [at.rect('-w / 2 + 24', 84, 'w / 2 - 24', 876, fine()), at.rect('-w * 0.04', 520, 'w * 0.04', 760, fine({ radius: 8 })), at.line('-w * 0.04', '580 + i * 60', 'w * 0.04', '580 + i * 60', rep(3, fine())), at.circle(0, 790, 9)]
      : [at.line('-w * 0.3', '130 + i * 30', 'w * 0.3', '130 + i * 30', rep(8, fine()))]),
  ]
  return {
    front: face(true),
    back: face(false),
    side: [at.rect('-d / 2 + 20', 0, 'd / 2 - 20', 60), at.round('-d / 2', 60, 'd / 2', 900, 24), at.line('d / 2 - 18', 84, 'd / 2 - 18', 876, fine())],
    solids: [
      block('-w / 2 + 30', 'w / 2 - 30', '-d / 2 + 20', 'd / 2 - 20', 0, 60, dark()),
      block('-w / 2', 'w / 2', '-d / 2', 'd / 2 - 6', 60, 900, { radius: 24 }),
      block('-w / 2 + 24', 'w / 2 - 24', 'd / 2 - 6', 'd / 2 - 2', 84, 876),
      block('-w * 0.04', 'w * 0.04', 'd / 2 - 2', 'd / 2', 520, 760, dark()),
    ],
  }
}

/** A run of conduit: a round pipe lying along X, with a coupling at each end and one in the middle. */
function conduit() {
  const at = elevation(0)
  const couplings: [string, string][] = [['-w / 2', '-w / 2 + min(60, w * 0.1)'], ['-min(30, w * 0.05)', 'min(30, w * 0.05)'], ['w / 2 - min(60, w * 0.1)', 'w / 2']]
  const along = [at.rect('-w / 2', 6, 'w / 2', 34), ...couplings.map(([a, b]) => at.rect(a, 0, b, 40))]
  /** Slices of a round section of radius `by` (a share of the depth across) about the middle height. */
  const pipe = (x0: string, x1: string, by: number, r: number, more: Record<string, unknown> = {}) =>
    [-1, -0.5, 0, 0.5].map((low) => {
      const half = Math.sqrt(1 - (low + 0.25) ** 2) * by
      return block(x0, x1, `-d * ${half.toFixed(3)}`, `d * ${half.toFixed(3)}`, 20 + r * low, 20 + r * (low + 0.5), more)
    })
  return {
    front: along,
    back: along,
    side: [{ ellipse: { cx: 0, cy: at.y(20), rx: 'd / 2', ry: 20 } }, { ellipse: { cx: 0, cy: at.y(20), rx: 'd * 0.35', ry: 14 }, ...fine() }],
    solids: [...pipe('-w / 2', 'w / 2', 0.36, 14, metal()), ...couplings.flatMap(([a, b]) => pipe(a, b, 0.5, 20))],
  }
}

// ---------------------------------------------------------------------------- all of them

export const SMALL_MODELS: Record<string, Record<string, unknown>> = {
  // Cabling.
  'tech.keystone': onWall(30, (c) => [box(-35, 35, 0, 8, c - 43, c + 43, { radius: 6 }), box(-13, 13, 8, 16, c - 14, c + 12, { finish: 'metal' })], (c) => ({
    front: (at) => [at.rect(-8, c - 8, 8, c + 6), ...[-5, -1.5, 2, 5].map((x) => at.line(x, c + 6, x, c + 1, fine())), ...dots([0], [c - 32, c + 32], 3)(at)],
  })),
  'tech.wallplate': onWall(90, (c) => [box(-43, 43, 0, 10, c - 60, c + 60, { radius: 8 }), box(-17, 17, 10, 13, c + 6, c + 36), box(-17, 17, 10, 13, c - 36, c - 6)], (c) => ({
    front: (at) => [c + 21, c - 21].map((z) => at.rect(-10, z - 8, 10, z + 8, fine())).concat(dots([0], [c - 50, c + 50], 3)(at)),
  })),
  'tech.cableentry': onWall(60, (c) => [barrel(0, c, 55, 0, 10), barrel(0, c, 34, 10, 26, 'metal'), barrel(0, c, 14, 26, 70, 'dark')]),
  'tech.conduit': conduit(),
  'tech.termbox': onWall(300, (c) => [box(-150, 150, 0, 100, c - 150, c + 150, { radius: 6 }), box(-138, 138, 100, 112, c - 138, c + 138), box(100, 124, 112, 120, c - 20, c + 20, { finish: 'metal' })], (c) => ({
    front: (at) => [at.line(-100, c - 120, 60, c - 120, fine()), at.line(-100, c - 100, 60, c - 100, fine()), at.line(-100, c - 80, 60, c - 80, fine())],
  })),

  // Networking.
  'tech.ap': hung(puck(0, 0, 45, -10, 0, 'metal'), puck(0, 0, 110, -30, -10), puck(0, 0, 102, -38, -30), puck(0, 0, 84, -45, -38), puck(0, 0, 22, -47, -45, 'light')),
  'tech.modem': onWall(200, (c) => [
    box(-120, 120, 0, 45, c - 100, c + 40, { radius: 10 }),
    box(-92, -80, 10, 22, c + 40, c + 100, { finish: 'dark' }),
    box(80, 92, 10, 22, c + 40, c + 100, { finish: 'dark' }),
    box(-100, 100, 45, 48, c - 14, c + 14, { finish: 'dark' }),
  ], (c) => ({
    front: (at) => [...dots([-70, -42, -14, 14, 42], [c], 5)(at), at.line(-90, c - 45, 90, c - 45, fine()), at.line(-90, c - 62, 90, c - 62, fine())],
  })),
  'tech.poe': free([box(-140, 140, -80, 80, 0, 40, { radius: 14 }), box(-70, -34, 80, 80.5, 10, 30, { finish: 'dark' }), box(34, 70, 80, 80.5, 10, 30, { finish: 'dark' })], {
    front: (at) => [at.circle(0, 20, 5, fine()), ...[-64, -58, -52, -46].map((x) => at.line(x, 30, x, 24, fine()))],
    back: (at) => [at.circle(-60, 20, 9), at.circle(-60, 20, 3, fine()), at.rect(40, 12, 80, 28, fine())],
  }),

  // Cameras.
  'tech.camera.fixed': onWall(120, (c) => [
    box(-45, 45, 0, 12, c - 55, c + 55, { radius: 8 }),
    box(-16, 16, 12, 80, c - 16, c + 16, { finish: 'metal' }),
    box(-70, 70, 80, 220, c - 55, c + 45, { radius: 14 }),
    box(-76, 76, 90, 245, c + 45, c + 55),
    barrel(0, c - 5, 38, 220, 250, 'dark'),
    barrel(0, c - 5, 20, 250, 260, 'metal'),
  ], (c) => ({ front: (at) => dots([-52, 52], [c - 36], 6)(at) })),
  'tech.camera.bullet': onWall(120, (c) => [
    box(-45, 45, 0, 14, c - 50, c + 50, { radius: 10 }),
    box(-14, 14, 14, 70, c - 14, c + 14, { finish: 'metal' }),
    barrel(0, c, 50, 60, 225),
    barrel(0, c, 55, 225, 250),
    barrel(0, c, 36, 250, 254, 'dark'),
    box(-44, 44, 90, 270, c + 50, c + 60),
  ]),
  'tech.camera.dome': hung(puck(0, 0, 85, -30, 0), puck(0, 0, 70, -42, -30, 'metal'), ...stack(domeBelow(62, -42, 70), 'glass'), puck(0, 0, 24, -88, -42, 'dark')),
  'tech.camera.ptz': hung(puck(0, 0, 90, -18, 0), puck(0, 0, 30, -40, -18, 'metal'), puck(0, 0, 80, -68, -40), ...stack(domeBelow(72, -68, 52)), box(-30, 30, 40, 72, -105, -68, { finish: 'dark' })),

  // Smart home.
  'tech.bulb': hung(puck(0, 0, 40, -8, 0), puck(0, 0, 14, -30, -8, 'metal'), puck(0, 0, 26, -52, -30, 'metal'), ...stack([[30, -62, -52], [44, -74, -62], [50, -90, -74], [44, -102, -90], [26, -110, -102]], 'light')),
  'tech.relay': onWall(80, (c) => [box(-55, 55, 0, 36, c - 28, c + 28, { radius: 5 }), box(-50, 50, 36, 44, c + 8, c + 24, { finish: 'metal' })], (c) => ({
    front: (at) => [...dots([-38, -19, 0, 19, 38], [c + 16], 4)(at), at.line(-32, c - 14, -8, c - 14), at.line(-8, c - 14, 14, c - 4), at.line(16, c - 14, 36, c - 14), at.circle(32, c - 2, 3, fine())],
  })),
  'tech.smartplug': onWall(60, (c) => [box(-43, 43, 0, 6, c - 43, c + 43, { radius: 8 }), barrel(0, c, 34, 6, 46), box(-6, 6, 46, 48, c + 18, c + 26, { finish: 'light' })], (c) => ({
    front: (at) => [at.circle(0, c, 24, fine()), at.line(-9, c - 4, -9, c + 10), at.line(9, c - 4, 9, c + 10), at.circle(0, c - 12, 4)],
  })),
  'tech.voice': free([puck(0, 0, 104, 0, 10, 'dark'), puck(0, 0, 110, 10, 62), puck(0, 0, 100, 62, 72), puck(0, 0, 60, 72, 80, 'dark')], {
    front: (at) => [at.line(-92, '20 + i * 9', 92, '20 + i * 9', rep(4, fine())), at.circle(0, 67, 3, fine())],
    back: (at) => [at.rect(-12, 18, 12, 30, fine())],
    side: (at) => [at.line(-92, '20 + i * 9', 92, '20 + i * 9', rep(4, fine()))],
  }),
  'tech.display': onWall(200, (c) => [box(-60, 60, 0, 14, c - 45, c + 45), box(-140, 140, 14, 32, c - 92, c + 92, { radius: 10 }), box(-126, 126, 32, 34, c - 78, c + 78, { finish: 'dark' })], (c) => ({
    front: (at) => [at.rect(-112, c - 8, -10, c + 64, fine({ radius: 6 })), ...[c + 52, c + 28, c + 4].map((z) => at.line(14, z, 110, z, fine())), ...[-90, -30, 30, 90].map((x) => at.rect(x - 20, c - 64, x + 20, c - 30, fine({ radius: 6 })))],
  })),
  'tech.hub': free([puck(0, 0, 105, 0, 8, 'dark'), box(-120, 120, -120, 120, 8, 44, { radius: 40 }), box(-80, 80, -80, 80, 44, 50, { radius: 30 })], {
    front: (at) => [...dots([-20, 0, 20], [26], 4)(at)],
    back: (at) => [at.rect(-70, 16, -44, 34, fine()), at.rect(-28, 16, -2, 34, fine()), at.circle(50, 25, 8, fine())],
  }),

  // Sensors.
  'tech.contact': onWall(40, (c) => [box(-42, -4, 0, 22, c - 50, c + 50, { radius: 8 }), box(8, 30, 0, 18, c - 30, c + 30, { radius: 6 })], (c) => ({
    front: (at) => [at.circle(-23, c + 34, 3, fine()), at.line(-4, c, 2, c, fine()), at.line(8, c, 14, c, fine())],
  })),
  'tech.presence': hung(puck(0, 0, 58, -12, 0), puck(0, 0, 50, -30, -12), puck(0, 0, 36, -36, -30, 'dark'), puck(0, 0, 12, -40, -36, 'metal')),
  'tech.climate': onWall(40, (c) => [box(-45, 45, 0, 22, c - 45, c + 45, { radius: 14 })], (c) => ({
    front: (at) => [at.rect(-30, c - 2, 30, c + 30, fine({ radius: 4 })), at.text(0, c + 6, '21°', 20, fine()), at.line(-22, '' + (c - 16) + ' - i * 8', 22, '' + (c - 16) + ' - i * 8', rep(3, fine()))],
  })),
  'tech.lux': onWall(40, (c) => [box(-36, 36, 0, 18, c - 36, c + 36, { radius: 10 }), barrel(0, c, 20, 18, 30, 'light')], (c) => ({ front: (at) => [at.circle(0, c, 9, fine())] })),
  'tech.leak': free([puck(-90, 0, 14, 0, 8, 'metal'), puck(90, 0, 14, 0, 8, 'metal'), puck(0, 0, 150, 8, 30), puck(0, 0, 120, 30, 40)], {
    front: (at) => [at.line(-130, 19, 130, 19, fine())],
    back: (at) => [at.line(-130, 19, 130, 19, fine())],
  }),
  'tech.co': hung(puck(0, 0, 90, -10, 0), puck(0, 0, 82, -20, -10, 'dark'), puck(0, 0, 90, -36, -20), puck(0, 0, 60, -40, -36), puck(35, 0, 8, -42, -40, 'light')),
  'tech.vibration': onWall(40, (c) => [box(-30, 30, 0, 20, c - 40, c + 40, { radius: 10 }), barrel(0, c - 8, 16, 20, 26, 'metal')], (c) => ({ front: (at) => dots([0], [c + 24], 4)(at) })),

  // Access and alarm.
  'tech.lock': onWall(120, (c) => [box(-36, 36, 0, 40, c - 80, c + 80, { radius: 24 }), barrel(0, c - 40, 24, 40, 54, 'metal'), box(-6, 6, 54, 76, c - 58, c - 22, { finish: 'metal' })], (c) => ({
    front: (at) => [...dots([-14, 14], [c + 52, c + 30, c + 8], 7)(at), at.circle(0, c + 68, 3, fine())],
  })),
  'tech.reader': onWall(120, (c) => [box(-42, 42, 0, 24, c - 62, c + 62, { radius: 12 }), box(-32, 32, 24, 26, c + 40, c + 48, { finish: 'light' })], (c) => ({
    front: (at) => [...[9, 18, 27].map((r): Shape => ({ arc: { cx: -8, cy: at.y(c - 4), r, from: -45, to: 45 }, ...fine() })), at.rect(-24, c - 44, 24, c - 34, fine({ radius: 4 }))],
  })),
  'tech.keypad': onWall(160, (c) => [box(-65, 65, 0, 30, c - 80, c + 80, { radius: 12 }), box(-48, 48, 30, 32, c + 36, c + 66, { finish: 'dark' }), ...[-32, 0, 32].flatMap((x) => [c + 14, c - 12, c - 38, c - 64].map((z) => box(x - 11, x + 11, 30, 34, z - 9, z + 9, { radius: 4 })))]),
  'tech.alarmpanel': onWall(250, (c) => [box(-160, 160, 0, 80, c - 125, c + 125, { radius: 8 }), box(-148, 148, 80, 92, c - 113, c + 113), box(108, 132, 92, 100, c - 14, c + 14, { finish: 'metal' })], (c) => ({
    front: (at) => [at.circle(120, c, 6, fine()), at.rect(-90, c + 40, 70, c + 80, fine()), ...dots([-76, -52, -28], [c + 16], 6)(at), at.line(-90, '' + (c - 30) + ' - i * 16', 70, '' + (c - 30) + ' - i * 16', rep(4, fine()))],
  })),
  'tech.siren': onWall(150, (c) => [box(-125, 125, 0, 60, c - 75, c + 75, { radius: 16 }), box(-60, 60, 60, 100, c + 14, c + 64, { finish: 'light', radius: 18 }), barrel(0, c - 34, 34, 60, 74, 'dark')], (c) => ({
    front: (at) => [at.circle(0, c - 34, 22, fine()), at.circle(0, c - 34, 10, fine()), ...[-95, 95].flatMap((x) => [c - 46, c - 30, c - 14].map((z) => at.line(x - 18, z, x + 18, z, fine())))],
  })),
  'tech.actuator': onWall(100, (c) => [
    box(-150, 40, 0, 90, c - 45, c + 45, { radius: 12 }),
    box(40, 130, 30, 60, c - 12, c + 12, { finish: 'metal' }),
    box(130, 150, 20, 70, c - 24, c + 24),
  ], (c) => ({ front: (at) => [at.circle(-120, c, 10, fine()), at.line(-90, c + 18, 10, c + 18, fine()), at.line(-90, c - 18, 10, c - 18, fine())] })),

  // Power.
  'tech.circuit': onWall(80, (c) => [box(-55, 55, 0, 30, c - 75, c + 75, { radius: 6 }), box(-42, 42, 30, 36, c - 62, c + 62), box(-12, 12, 36, 48, c - 22, c + 22, { finish: 'dark' })], (c) => ({
    front: (at) => [...dots([0], [c - 48, c + 48], 4)(at), at.line(-30, c + 32, 30, c + 32, fine())],
  })),
  'tech.battery': battery(),
}

