/**
 * The room fans (pedestal, desk, tower, box): their plan symbols, elevations and 3D, laid over what
 * `build.ts` makes of their `Device` as `models.ts` is. The front is +Y.
 *
 * On the plan: the stand, the head as seen from above, arrows where it blows (none when off) and,
 * when it oscillates, the arc it sweeps. All of it stays inside the footprint, so that the plan and
 * the elevations agree.
 *
 * A head is written in its own frame, `u` across, `v` forward and `w` up from the point it tilts
 * about, and turned by the tilt into the object's (`tilted`). The sizes are those such fans usually
 * have: a drawing's proportions, not a product's.
 */
import type { Shape } from './glyphs'
import { block, circle, closed, dark, disc, elevation, fine, line, metal, path, rect, rep } from './models'

type E = number | string
type Solid = Record<string, unknown>
type More = Record<string, unknown>
/** A point of a head: across, forward and up from where it tilts. */
type P = [u: E, v: E, w: E]

const floor = elevation(0)
const num = (v: number) => (v < 0 ? `(${v})` : String(v))
/** An expression as a factor: in parentheses only where it is a sum or worse, so that what is written stays short. */
const factor = (e: E) => (/^[\w.* ]+$/.test(String(e).replace(/\(-[\d.]+\)/g, '1')) ? String(e) : `(${e})`)
const times = (f: number, by: string) => `${factor(by)} * ${num(Math.round(f * 1000) / 1000)}`

// ---------------------------------------------------------------------------- the head

/**
 * The values each fan that tilts names (`let`): the point its head tilts about, `z` above the floor,
 * and the cosine and sine of its tilt, worked out once rather than in each of its hundreds of points.
 */
const tilting = (z: string) => ({ z, c: `cos(${TILT})`, s: `sin(${TILT})` })

/** A head that tilts about the point `z` above the floor, by the tilt (up above zero). */
function tilted() {
  const y = (v: E, w: E) => `${factor(v)} * c - ${factor(w)} * s`
  const high = (v: E, w: E) => `z + ${factor(w)} * c + ${factor(v)} * s`
  return {
    y,
    high,
    /** A point of a side view: along the plan's Y, and up from the floor. */
    side: (v: E, w: E): [E, E] => [y(v, w), `-(${high(v, w)})`],
    /** A box of the head: `u0` to `u1` across, `v0` to `v1` deep, `w0` to `w1` up. */
    box(u0: E, u1: E, v0: E, v1: E, w0: E, w1: E, more: More = {}): Solid {
      const ring = (w: E): [E, E][] => [[u0, y(v0, w)], [u1, y(v0, w)], [u1, y(v1, w)], [u0, y(v1, w)]]
      const heights = (w: E) => [high(v0, w), high(v0, w), high(v1, w), high(v1, w)]
      return { path: ring(w0), upper: ring(w1), bottom: 0, top: 0, bottoms: heights(w0), tops: heights(w1), ...more }
    },
    /** A bar that runs more across than up: from `p` to `q`, `tp` and `tq` thick (up), `deep` front to back. */
    across(p: P, q: P, tp: E, tq: E, deep: E, more: More = {}): Solid {
      const corner = ([u, v, w]: P, out: 1 | -1, t: E, over: 1 | -1) => ({ u, v: `(${v}) + ${num(out / 2)} * (${deep})`, w: `(${w}) + ${num(over / 2)} * (${t})` })
      const ring = (over: 1 | -1) => [corner(p, -1, tp, over), corner(q, -1, tq, over), corner(q, 1, tq, over), corner(p, 1, tp, over)]
      return {
        path: ring(-1).map((k): [E, E] => [k.u, y(k.v, k.w)]),
        upper: ring(1).map((k): [E, E] => [k.u, y(k.v, k.w)]),
        bottom: 0,
        top: 0,
        bottoms: ring(-1).map((k) => high(k.v, k.w)),
        tops: ring(1).map((k) => high(k.v, k.w)),
        ...more,
      }
    },
    /** A bar that runs more up than across: from `p` (below) to `q`, `tp` and `tq` wide, `deep` front to back. */
    up(p: P, q: P, tp: E, tq: E, deep: E, more: More = {}): Solid {
      const ring = ([u, v, w]: P, t: E) => ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => ({ u: `(${u}) + ${num(i / 2)} * (${t})`, v: `(${v}) + ${num(j / 2)} * (${deep})`, w }))
      const [low, top] = [ring(p, tp), ring(q, tq)]
      return {
        path: low.map((k): [E, E] => [k.u, y(k.v, k.w)]),
        upper: top.map((k): [E, E] => [k.u, y(k.v, k.w)]),
        bottom: 0,
        top: 0,
        bottoms: low.map((k) => high(k.v, k.w)),
        tops: top.map((k) => high(k.v, k.w)),
        ...more,
      }
    },
  }
}
type Head = ReturnType<typeof tilted>

/** A bar between two points `radius` and `angle` (degrees, from across, up) round the head's axis, at the depths given. */
function spoke(head: Head, from: [radius: string, angle: number, v: E], to: [radius: string, angle: number, v: E], wide: [E, E], deep: E, more: More = {}): Solid {
  const at = ([r, angle, v]: [string, number, E]): [P, number, number] => {
    const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)]
    return [[times(c, r), v, times(s, r)], c, s]
  }
  const [[p, pc, ps], [q, qc, qs]] = [at(from), at(to)]
  // Which way it mostly runs says how it is built: across with sloping faces, up with leaning sides.
  if (Math.abs(qs - ps) > Math.abs(qc - pc)) return ps < qs ? head.up(p, q, wide[0], wide[1], deep, more) : head.up(q, p, wide[1], wide[0], deep, more)
  return head.across(p, q, wide[0], wide[1], deep, more)
}

/** A ring of `n` straight pieces round the head's axis, `radius` from it, at depth `v`. */
function ring(head: Head, radius: string, v: E, thick: number, deep: number, n: number, more: More = {}): Solid[] {
  return Array.from({ length: n }, (_, i) => {
    const [a, b] = [(i * 360) / n, ((i + 1) * 360) / n]
    const middle = ((a + b) / 2) * (Math.PI / 180)
    // A piece that runs steeply is wider across by its slope, so that the ring keeps its weight.
    const slope = Math.max(Math.abs(Math.sin(middle)), Math.abs(Math.cos(middle)))
    const wide = Math.round((thick / Math.max(0.35, slope)) * 10) / 10
    return spoke(head, [radius, a, v], [radius, b, v], [wide, wide], deep, more)
  })
}

/** A round body lying along the head's axis: slices narrowing to its top and bottom. */
function drum(head: Head, radius: string, v0: E, v1: E, more: More = {}, n = 6): Solid[] {
  return Array.from({ length: n }, (_, i) => {
    const [low, high] = [-1 + (2 * i) / n, -1 + (2 * (i + 1)) / n]
    const middle = (low + high) / 2
    const half = times(Math.sqrt(1 - middle * middle), radius)
    return head.box(`-(${half})`, half, v0, v1, times(low, radius), times(high, radius), more)
  })
}

// ---------------------------------------------------------------------------- the plan

/** Whether it blows: the plan shows no arrows for one switched off. */
const ON = 'on'
/** Degrees each side of its middle an oscillating head sweeps. */
const HALF = 'max(0, min(150, oscillationAngle)) / 2'

/** An arrow from `y0` to `y1` at `x`, leaning out by `lean` over its length. */
function arrow(x: E, y0: E, y1: E, head: E, when: string, lean: E = 0): Shape[] {
  const tip = `(${x}) + (${lean})`
  return [
    path([[x, y0], [tip, y1]], fine({ when })),
    path([[`${tip} - (${head})`, `(${y1}) - (${head})`], [tip, y1], [`${tip} + (${head})`, `(${y1}) - (${head})`]], fine({ when })),
  ]
}

/** The arc an oscillating head sweeps, round the point it turns on, an arrowhead at each end. */
function sweep(radius: string): Shape[] {
  const when = `oscillate && (${HALF}) > 1`
  const size = times(0.11, radius)
  const end = (side: 1 | -1): Shape => {
    const a = `90 + ${num(side)} * (${HALF})`
    const [x, y] = [`(${radius}) * cos(${a})`, `(${radius}) * sin(${a})`]
    // Back along the arc from its end, and to either side of it.
    const [bx, by] = [`${x} + ${num(side)} * (${size}) * sin(${a})`, `${y} - ${num(side)} * (${size}) * cos(${a})`]
    const [ox, oy] = [`(${size}) * 0.6 * cos(${a})`, `(${size}) * 0.6 * sin(${a})`]
    return path([[`${bx} + ${ox}`, `${by} + ${oy}`], [x, y], [`${bx} - ${ox}`, `${by} - ${oy}`]], fine({ when }))
  }
  return [{ arc: { cx: 0, cy: 0, r: radius, from: `90 - (${HALF})`, to: `90 + (${HALF})` }, ...fine({ when, dash: [4, 3] }) }, end(1), end(-1)]
}

/** A head with a guard seen from above: its guard, its blades' plane and the motor behind. */
function headPlan(G: string): Shape[] {
  const x = (f: number) => times(f, G)
  return [
    closed([[x(-0.5), x(0.02)], [x(0.5), x(0.02)], [x(0.47), x(0.08)], [x(0.26), x(0.15)], [x(-0.26), x(0.15)], [x(-0.47), x(0.08)]]),
    line(x(-0.49), x(0.06), x(0.49), x(0.06), fine()),
    rect(x(-0.15), x(-0.3), x(0.15), x(0.02), { radius: x(0.08) }),
  ]
}

/** The arrows of a head with a guard. */
const headArrows = (G: string) => [-1, 0, 1].flatMap((k) => arrow(times(0.17 * k, G), times(0.19, G), times(0.42, G), times(0.04, G), ON, times(0.04 * k, G)))

// ---------------------------------------------------------------------------- pedestal and desk fans

/** The head's guard, motor, blades and hub in 3D; `G` across its guard. */
function headSolids(head: Head, G: string): Solid[] {
  const R = times(0.5, G)
  const [rim, face, back] = [times(0.035, G), times(0.14, G), times(-0.06, G)]
  const hub = times(0.11, G)
  return [
    ...ring(head, R, rim, 16, 34, 16, metal()),
    ...ring(head, times(0.34, G), face, 6, 6, 12, metal()),
    ...ring(head, times(0.34, G), back, 6, 6, 12, metal()),
    // The wires from the hub out to the rim, in front and behind.
    ...Array.from({ length: 12 }, (_, i) => spoke(head, [hub, i * 30, face], [times(0.98, R), i * 30, rim], [5, 5], 5, metal())),
    ...Array.from({ length: 6 }, (_, i) => spoke(head, [hub, i * 60 + 30, back], [times(0.98, R), i * 60 + 30, rim], [5, 5], 5, metal())),
    ...drum(head, hub, times(0.11, G), times(0.155, G), dark()),
    // Three blades, wider at their tips.
    ...[90, 210, 330].map((a) => spoke(head, [times(0.08, G), a, times(0.04, G)], [times(0.4, G), a, times(0.04, G)], [times(0.14, G), times(0.27, G)], 10)),
    ...drum(head, times(0.15, G), times(-0.32, G), times(-0.04, G)),
    ...drum(head, times(0.1, G), times(-0.35, G), times(-0.32, G), dark(), 4),
  ]
}

/** The head from in front (a tilted guard is seen as much less high as it leans) or from behind. */
function headFront(G: string, back: boolean): Shape[] {
  const R = times(0.5, G)
  const round = (r: string, more: More = {}): Shape => ({ ellipse: { cx: 0, cy: '-z', rx: r, ry: `${factor(r)} * c` }, ...more })
  const at = (r: string, a: number): [E, E] => [times(Math.cos((a * Math.PI) / 180), r), `-z - ${times(Math.sin((a * Math.PI) / 180), r)} * c`]
  const wires = (from: string, n: number, turn = 0) => Array.from({ length: n }, (_, i) => path([at(from, (i * 360) / n + turn), at(R, (i * 360) / n + turn)], fine()))
  const blade = (a: number) => closed([at(times(0.08, G), a - 40), at(times(0.3, G), a - 30), at(times(0.42, G), a - 6), at(times(0.4, G), a + 22), at(times(0.24, G), a + 34), at(times(0.09, G), a + 40)], { radius: times(0.09, G), ...fine() })
  return [
    round(R),
    round(`(${R}) - 12`, fine()),
    ...(back
      ? [...wires(times(0.19, G), 16), round(times(0.19, G)), round(times(0.11, G), fine())]
      : [round(times(0.34, G), fine()), ...wires(times(0.11, G), 24), blade(90), blade(210), blade(330), round(times(0.11, G)), round(times(0.04, G), fine())]),
  ]
}

/** The head from the side: its domed guard and the motor behind it. */
function headSide(head: Head, G: string): Shape[] {
  const x = (f: number) => times(f, G)
  const at = (v: number, w: number) => head.side(x(v), x(w))
  return [
    closed([at(0.035, 0.5), at(0.1, 0.42), at(0.14, 0.24), at(0.14, -0.24), at(0.1, -0.42), at(0.035, -0.5), at(-0.02, -0.45), at(-0.06, -0.3), at(-0.06, 0.3), at(-0.02, 0.45)]),
    path([at(0.035, 0.5), at(0.035, -0.5)], fine()),
    closed([at(0.14, 0.11), at(0.155, 0.08), at(0.155, -0.08), at(0.14, -0.11)], fine()),
    closed([at(-0.06, 0.15), at(-0.28, 0.14), at(-0.32, 0.08), at(-0.32, -0.08), at(-0.28, -0.14), at(-0.06, -0.15)]),
    ...[-0.14, -0.19, -0.24].map((v) => path([at(v, 0.09), at(v, -0.09)], fine())),
  ]
}

/** The blade diameter as it is drawn, and the guard round it. */
const blades = (least: number, most: number) => `max(${least}, min(${most}, diameter))`
const guard = (D: string) => `(${D}) * 1.12`
const TILT = 'max(-30, min(30, tilt))'
/** The height at which a pole `back` behind the pivot meets the underside of the motor, however the head leans. */
const meets = (back: number) => `z - (${times(0.15, 'G')} + ${times(back, 'G')} * s) / c`

function pedestal(): More {
  const [G, H, z, collar, neck] = ['G', 'H', 'z', 'collar', 'neck']
  const values = { G: guard(blades(200, 600)), H: 'max(G + 350, min(2000, height))', ...tilting('H - G / 2'), collar: 'z * 0.56', neck: meets(0.18) }
  const head = tilted()
  const g = (f: number) => times(f, G)
  /** The pole stands back from the head's middle, under the motor. */
  const poleY = g(-0.18)
  const base = [floor.round(g(-0.45), 0, g(0.45), 22, 10), floor.round(g(-0.2), 22, g(0.2), 44, 8)]
  const stand = (x: E) => [
    floor.rect(`${x} - 17`, 44, `${x} + 17`, collar),
    floor.rect(`${x} - 11`, collar, `${x} + 11`, neck),
    floor.rect(`${x} - 24`, `${collar} - 40`, `${x} + 24`, `${collar} + 12`),
  ]
  const front: Shape[] = [
    ...base,
    ...stand(0),
    floor.round(-36, `${collar} - 200`, 36, `${collar} - 70`, 10),
    ...[0, 1, 2, 3].map((i) => floor.circle(0, `${collar} - 90 - ${i * 26}`, 7, fine())),
    ...headFront(G, false),
  ]
  const back: Shape[] = [
    ...base,
    ...headFront(G, true),
    ...stand(0),
    floor.round(g(-0.15), `${z} - ${g(0.15)}`, g(0.15), `${z} + ${g(0.15)}`, g(0.08)),
  ]
  const side: Shape[] = [
    ...base,
    ...stand(poleY),
    floor.round(`${poleY} + 17`, `${collar} - 200`, `${poleY} + 62`, `${collar} - 70`, 8),
    ...headSide(head, G),
  ]
  return {
    let: values,
    height: H,
    front,
    back,
    side,
    draw: [
      // The round foot, the pole in it.
      circle(0, 0, g(0.45), fine()),
      circle(0, poleY, 'min(30, ' + g(0.07) + ')', fine()),
      ...headPlan(G),
      ...headArrows(G),
      ...sweep(g(0.5)),
    ],
    solids: [
      disc(0, 0, g(0.45), g(0.45), 0, 22),
      disc(0, 0, g(0.2), g(0.2), 22, 44),
      disc(0, poleY, 17, 17, 44, collar),
      disc(0, poleY, 11, 11, collar, neck, metal()),
      disc(0, poleY, 24, 24, `${collar} - 40`, `${collar} + 12`, dark()),
      // The switches on the pole, and the joint the head tilts on.
      block(-36, 36, `${poleY} + 14`, `${poleY} + 60`, `${collar} - 200`, `${collar} - 70`, { radius: 10 }),
      block(-20, 20, `${poleY} + 60`, `${poleY} + 63`, `${collar} - 185`, `${collar} - 85`, dark()),
      block(-24, 24, `${poleY} - 24`, `${poleY} + 24`, `${neck} - ${g(0.05)}`, neck, dark()),
      ...headSolids(head, G),
    ],
  }
}

function desk(): More {
  const [G, H, z, neck] = ['G', 'H', 'z', 'neck']
  const values = { G: guard(blades(150, 450)), H: 'max(G + 70, min(900, height))', ...tilting('H - G / 2'), neck: meets(0.16) }
  const head = tilted()
  const g = (f: number) => times(f, G)
  const neckY = g(-0.16)
  const BASE = 34
  const base = [floor.round(g(-0.34), 0, g(0.34), BASE, 12)]
  const stem = (x: E) => floor.rect(`${x} - ${g(0.07)}`, BASE, `${x} + ${g(0.07)}`, neck)
  return {
    let: values,
    height: H,
    front: [...base, stem(0), ...headFront(G, false), ...[-1, 1].map((k) => floor.round(`${k} * ${g(0.09)} - 13`, 9, `${k} * ${g(0.09)} + 13`, 25, 4, fine()))],
    back: [...base, ...headFront(G, true), stem(0), floor.round(g(-0.15), `${z} - ${g(0.15)}`, g(0.15), `${z} + ${g(0.15)}`, g(0.08))],
    side: [floor.round(g(-0.34), 0, g(0.34), BASE, 12), stem(neckY), ...headSide(head, G)],
    draw: [
      // The foot, rounded at its corners: what tells it from a pedestal's round one.
      rect(g(-0.34), g(-0.34), g(0.34), g(0.34), { radius: g(0.16), ...fine() }),
      // Its two switches, between the arrows.
      ...[-1, 1].map((k) => circle(`${k} * ${g(0.09)}`, g(0.27), g(0.03), fine())),
      ...headPlan(G),
      ...headArrows(G),
      // Shorter than a pedestal's: the foot is nearly all there is to it from the side.
      ...sweep(g(0.44)),
    ],
    solids: [
      block(g(-0.34), g(0.34), g(-0.34), g(0.34), 0, BASE, { radius: g(0.16) }),
      ...[-1, 1].map((k) => block(`${k} * ${g(0.09)} - 13`, `${k} * ${g(0.09)} + 13`, g(0.23), g(0.31), BASE, BASE + 6, dark())),
      disc(0, neckY, g(0.075), g(0.075), BASE, neck),
      block(g(-0.07), g(0.07), `${neckY} - ${g(0.08)}`, `${neckY} + ${g(0.08)}`, `${neck} - 20`, neck, dark()),
      ...headSolids(head, G),
    ],
  }
}

// ---------------------------------------------------------------------------- tower fan

/** A column with a tall slot it blows from; it oscillates on its foot and does not tilt. */
function tower(): More {
  const H = 'max(500, min(1400, height))'
  const [from, to] = [`(${H}) * 0.25`, `(${H}) * 0.87`]
  const slats = `floor(((${H}) * 0.62) / 28)`
  const body = (rear: boolean): Shape[] => [
    floor.round(-150, 0, 150, 30, 14),
    floor.round(-110, 30, 110, `(${H}) - 24`, 40),
    floor.round(-100, `(${H}) - 24`, 100, H, 12),
    ...(rear
      ? [floor.round(-80, `(${H}) * 0.16`, 80, `(${H}) * 0.82`, 20), floor.line('-60 + i * 20', `(${H}) * 0.18`, '-60 + i * 20', `(${H}) * 0.8`, rep(7, fine()))]
      : [floor.round(-64, from, 64, to, 30), floor.line(-58, `${from} + 16 + i * 28`, 58, `${from} + 16 + i * 28`, rep(slats, fine())), floor.line(0, from, 0, to, fine()), floor.circle(0, `(${H}) * 0.14`, 12, fine())]),
  ]
  return {
    height: H,
    front: body(false),
    back: body(true),
    side: [
      floor.round(-150, 0, 150, 30, 14),
      floor.round(-105, 30, 100, `(${H}) - 24`, 40),
      floor.round(-95, `(${H}) - 24`, 90, H, 12),
      floor.line(72, from, 72, to, fine()),
      floor.line(-70, `(${H}) * 0.18`, -70, `(${H}) * 0.8`, fine()),
    ],
    draw: [
      circle(0, 0, 150, fine()),
      rect(-110, -105, 110, 100, { radius: 85 }),
      // The slot it blows from, along its front, and its knob.
      path([[-64, 92], [-44, 106], [0, 111], [44, 106], [64, 92]]),
      circle(0, -40, 26, fine()),
      ...[-1, 0, 1].flatMap((k) => arrow(`${k * 46}`, 118, 156, 12, ON, k * 14)),
      ...sweep('172'),
    ],
    solids: [
      disc(0, 0, 150, 150, 0, 30),
      block(-110, 110, -105, 100, 30, `(${H}) - 24`, { radius: 85 }),
      block(-100, 100, -95, 90, `(${H}) - 24`, H, { radius: 78 }),
      disc(0, -40, 26, 26, H, `(${H}) + 6`, dark()),
      block(-64, 64, 92, 103, from, to, { radius: 6, ...dark() }),
      block(-58, 58, 103, 106, `${from} + 12 + i * 28`, `${from} + 18 + i * 28`, rep(slats, metal())),
      block(-78, 78, -110, -105, `(${H}) * 0.16`, `(${H}) * 0.82`, dark()),
    ],
  }
}

// ---------------------------------------------------------------------------- box fan

/** A square frame with a fan in it, on two feet; it tilts and does not oscillate. */
function boxFan(): More {
  const [S, H, z, rim, inner, R] = ['S', 'H', 'z', 'rim', 'inner', 'R']
  const s = (f: number) => times(f, S)
  const values = { S: 'max(250, min(750, size))', H: 'S + 30', ...tilting('30 + S / 2'), rim: `min(34, ${s(0.08)})`, inner: 'S / 2 - rim', R: 'inner - 8' }
  const head = tilted()
  const oval = (r: string, more: More = {}): Shape => ({ ellipse: { cx: 0, cy: '-z', rx: r, ry: `${factor(r)} * c` }, ...more })
  const at = (r: string, a: number): [E, E] => [times(Math.cos((a * Math.PI) / 180), r), `-z - ${times(Math.sin((a * Math.PI) / 180), r)} * c`]
  const up = (w: string) => `-z - ${factor(w)} * c`
  const face = (rear: boolean): Shape[] => [
    closed([[s(-0.5), up(s(0.5))], [s(0.5), up(s(0.5))], [s(0.5), up(s(-0.5))], [s(-0.5), up(s(-0.5))]], { radius: 24 }),
    rect(`-(${inner})`, up(inner), inner, up(`-(${inner})`), { radius: 18, ...fine() }),
    oval(R, fine()),
    ...(rear
      ? [oval(s(0.16)), ...Array.from({ length: 4 }, (_, i) => path([at(s(0.16), i * 90 + 45), at(R, i * 90 + 45)], fine()))]
      : [...Array.from({ length: 5 }, (_, i) => closed([at(s(0.09), i * 72 + 50), at(s(0.3), i * 72 + 60), at(s(0.41), i * 72 + 88), at(s(0.38), i * 72 + 118), at(s(0.09), i * 72 + 122)], { radius: s(0.08), ...fine() })), oval(s(0.09))]),
    // The bars of its grille.
    ...[-3, -2, -1, 0, 1, 2, 3].map((k) => line(`-(${inner})`, up(times(0.11 * k, S)), inner, up(times(0.11 * k, S)), fine())),
    ...[-1, 1].map((k) => floor.rect(`${k} * ${s(0.36)} - 24`, 0, `${k} * ${s(0.36)} + 24`, 30)),
  ]
  const at3 = (v: number, w: string) => head.side(v, w)
  const solids: Solid[] = [
    ...[-1, 1].map((k) => block(`${k} * ${s(0.36)} - 24`, `${k} * ${s(0.36)} + 24`, -110, 110, 0, 30, dark())),
    // The frame.
    head.box(s(-0.5), s(0.5), -65, 65, `(${S}) / 2 - ${rim}`, s(0.5)),
    head.box(s(-0.5), s(0.5), -65, 65, s(-0.5), `${rim} - (${S}) / 2`),
    head.box(s(-0.5), `${rim} - (${S}) / 2`, -65, 65, `${rim} - (${S}) / 2`, inner),
    head.box(inner, s(0.5), -65, 65, `${rim} - (${S}) / 2`, inner),
    // Grilles, in front and behind.
    ...[-3, -2, -1, 0, 1, 2, 3].flatMap((k) => [58, -58].map((v) => head.box(`-(${inner})`, inner, v - 3, v + 3, `${times(0.11 * k, S)} - 3`, `${times(0.11 * k, S)} + 3`, metal()))),
    ...[58, -58].map((v) => head.box(-4, 4, v - 4, v + 4, `-(${inner})`, inner, metal())),
    ...drum(head, s(0.1), 30, 70, dark()),
    ...drum(head, s(0.12), -40, 30),
    ...Array.from({ length: 5 }, (_, i) => spoke(head, [s(0.08), i * 72 + 90, 12], [s(0.4), i * 72 + 90, 12], [s(0.11), s(0.24)], 10)),
    // The speed knob on top.
    head.box(-28, 28, -20, 20, s(0.5), `(${S}) / 2 + 14`, dark()),
  ]
  return {
    let: values,
    height: H,
    front: face(false),
    back: face(true),
    side: [
      closed([at3(-65, s(0.5)), at3(65, s(0.5)), at3(65, s(-0.5)), at3(-65, s(-0.5))], { radius: 16 }),
      path([at3(-52, s(0.46)), at3(-52, s(-0.46))], fine()),
      path([at3(52, s(0.46)), at3(52, s(-0.46))], fine()),
      closed([at3(-20, s(0.5)), at3(-20, `(${S}) / 2 + 14`), at3(20, `(${S}) / 2 + 14`), at3(20, s(0.5))]),
      floor.rect(-110, 0, 110, 30),
    ],
    draw: [
      rect(s(-0.5), -65, s(0.5), 65, { radius: 20 }),
      line(`-(${inner})`, -48, inner, -48, fine()),
      line(`-(${inner})`, 48, inner, 48, fine()),
      // Its feet, and the fan in it as plans show one.
      ...[-1, 1].flatMap((k) => [rect(`${k} * ${s(0.36)} - 24`, -110, `${k} * ${s(0.36)} + 24`, -65), rect(`${k} * ${s(0.36)} - 24`, 65, `${k} * ${s(0.36)} + 24`, 110)]),
      ...[-1, 1].map((k): Shape => ({ ellipse: { cx: times(0.19 * k, S), cy: 0, rx: s(0.16), ry: 30 }, ...fine() })),
      circle(0, 0, 22),
      ...[-1, 1].flatMap((k) => arrow(times(0.14 * k, S), 40, 106, 18, ON)),
    ],
    solids,
  }
}

export const FANS: Record<string, More> = {
  'tech.fan.pedestal': pedestal(),
  'tech.fan.desk': desk(),
  'tech.fan.tower': tower(),
  'tech.fan.box': boxFan(),
}
