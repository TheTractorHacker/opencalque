import { describe, expect, it } from 'vitest'
import {
  applyOps,
  canCutRun,
  canExplode,
  CABLE_DASHES,
  clonesOps,
  copyNodes,
  createDocument,
  duplicatePageOps,
  joinKeepsCablesApart,
  joinOps,
  offsetOps,
  Registry,
  pasteNodes,
  splitOps,
  splitPlace,
  toSVG,
  trimOps,
  trimPlace,
  type Cable,
  type Document,
  type NodeOf,
  type Op,
} from '../src'

const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node: { parent: 'page_1', ...node } }) as Op
const at = (x: number, y = 0) => ({ x, y })
const run = (id: string, points: { x: number; y: number }[], cable: Partial<Cable> = {}) => add({ type: 'polyline', id, points, cable: { id: 'C001', ...cable } })
const make = (...ops: Op[]) => applyOps(createDocument(), ops)
const line = (doc: Document, id: string) => doc.nodes[id] as NodeOf<'polyline'>
const split = (doc: Document, id: string, x: number) => applyOps(doc, splitOps(doc.nodes[id], splitPlace(doc.nodes[id], at(x))!, 'second', doc)!)
const runsOf = (doc: Document) => Object.values(doc.nodes).flatMap((n) => (n.type === 'polyline' && n.cable ? [n] : []))

describe('splitting a cable run', () => {
  const whole = { z: [0, 0, 3000, 3000], drops: [{ at: 0, length: 500 }, { at: 3, length: 700 }], serviceLoop: 1000, notes: 'n', status: 'planned', switchPort: { node: 'sw', port: '1' } }
  const doc = make(run('a', [at(0), at(4000), at(4000), at(8000)], whole))

  it('gives the second part a new ID and shares heights and drops out, with nothing doubled', () => {
    const after = split(doc, 'a', 2000)
    expect(line(after, 'a').cable).toMatchObject({ id: 'C001', z: [0, 0], drops: [{ at: 0, length: 500 }], serviceLoop: 1000, notes: 'n' })
    const second = line(after, 'second')
    expect(second.cable).toMatchObject({ id: 'C002', z: [0, 0, 3000, 3000], drops: [{ at: 3, length: 700 }] })
    expect(second.points).toEqual([at(2000), at(4000), at(4000), at(8000)])
    for (const key of ['serviceLoop', 'notes', 'switchPort'] as const) expect(second.cable![key]).toBeUndefined()
  })

  it('keeps a riser at the cut whole, with the first part, and works out the height within a slope', () => {
    const riser = split(doc, 'a', 4000)
    expect(line(riser, 'a').cable!.z).toEqual([0, 0, 3000])
    expect(line(riser, 'second').cable!.z).toEqual([3000, 3000])
    const slope = split(make(run('a', [at(0), at(4000)], { z: [0, 2000] })), 'a', 1000)
    expect(line(slope, 'a').cable!.z).toEqual([0, 500])
    expect(line(slope, 'second').cable!.z).toEqual([500, 2000])
  })

  it('sends each end to its side, also on a route drawn from "to" to "from"', () => {
    const ends = make(
      add({ type: 'rect', id: 'panel', x: 8000, y: 0, width: 1, height: 1 }),
      add({ type: 'rect', id: 'jack', x: 0, y: 0, width: 1, height: 1 }),
      run('a', [at(0), at(8000)], { from: { node: 'panel', port: '3' }, to: { node: 'jack' } }),
    )
    const after = split(ends, 'a', 2000)
    expect(line(after, 'a').cable).toMatchObject({ to: { node: 'jack' } })
    expect(line(after, 'a').cable!.from).toBeUndefined()
    expect(line(after, 'second').cable).toMatchObject({ from: { node: 'panel', port: '3' } })
    expect(line(after, 'second').cable!.to).toBeUndefined()
  })

  it('is refused once measured or tested, and without the drawing', () => {
    for (const fact of [{ measuredLength: 9000 }, { testResult: { result: 'pass' } }]) {
      const built = make(run('a', [at(0), at(8000)], fact))
      expect(canCutRun(built.nodes.a, 2)).toBe(false)
      expect(splitOps(built.nodes.a, splitPlace(built.nodes.a, at(4000))!, 'x', built)).toBeNull()
    }
    expect(splitOps(doc.nodes.a, splitPlace(doc.nodes.a, at(2000))!, 'x')).toBeNull()
  })

  it('keeps a curve’s drops on the part they were on, and refuses its heights', () => {
    const curve = [at(0), at(3000, 1000), at(6000, -1000), at(9000)]
    const doc = make(add({ type: 'polyline', id: 'a', smooth: true, points: curve, cable: { id: 'C001', drops: [{ at: 0, length: 1 }, { at: 3, length: 2 }] } }))
    const after = split(doc, 'a', 4500)
    expect(line(after, 'a').cable!.drops).toEqual([{ at: 0, length: 1 }])
    expect(line(after, 'second').cable!.drops).toEqual([{ at: line(after, 'second').points.length - 1, length: 2 }])
    expect(canCutRun(make(add({ type: 'polyline', id: 'a', smooth: true, points: curve, cable: { id: 'C', z: [0, 0, 0, 1] } })).nodes.a, 2)).toBe(false)
  })
})

describe('trimming a cable run', () => {
  const crossing = (x: number) => add({ type: 'line', id: `x${x}`, a: at(x, -100), b: at(x, 100) })
  const trim = (doc: Document, x: number) => applyOps(doc, trimOps(doc.nodes.a, trimPlace(doc, doc.nodes.a, at(x))!, 'second', doc)!)

  it('moves heights and drops with the points kept at an end', () => {
    const doc = make(run('a', [at(0), at(4000), at(8000)], { z: [0, 2000, 3000], drops: [{ at: 0, length: 5 }, { at: 2, length: 7 }], measuredLength: 9000 }), crossing(2000))
    expect(line(trim(doc, 1000), 'a').cable).toMatchObject({ z: [1000, 2000, 3000], drops: [{ at: 2, length: 7 }], measuredLength: 9000 })
    expect(line(trim(doc, 6000), 'a').cable).toMatchObject({ z: [0, 1000], drops: [{ at: 0, length: 5 }] })
  })

  it('makes two cables of a stretch taken from the middle', () => {
    const doc = make(run('a', [at(0), at(8000)], { drops: [{ at: 1, length: 7 }] }), crossing(2000), crossing(6000))
    const after = trim(doc, 4000)
    expect(runsOf(after).map((n) => n.cable!.id).sort()).toEqual(['C001', 'C002'])
    expect(line(after, 'a').cable!.drops).toBeUndefined()
    expect(line(after, 'second').cable!.drops).toEqual([{ at: 1, length: 7 }])
  })
})

describe('joining cable runs', () => {
  const plain = (id: string, a: number, b: number) => add({ type: 'line', id, a: at(a), b: at(b) })
  const data = { z: [0, 100], drops: [{ at: 1, length: 9 }] }

  it('keeps the one cable, its heights and drops moved with its points', () => {
    const doc = make(plain('before', -1000, 0), run('a', [at(0), at(1000)], data), plain('after', 2000, 1000))
    const after = applyOps(doc, joinOps(doc, ['before', 'after', 'a'])!.ops)
    expect(line(after, 'a').points.map((p) => p.x)).toEqual([-1000, 0, 1000, 2000])
    expect(line(after, 'a').cable).toEqual({ id: 'C001', z: [null, 0, 100, null], drops: [{ at: 2, length: 9 }] })
  })

  it('leaves two cable runs apart, and says so, and never closes one', () => {
    const doc = make(run('a', [at(0), at(1000)]), run('b', [at(1000), at(2000)], { id: 'C002', notes: 'b' }))
    expect(joinOps(doc, ['a', 'b'])).toBeNull()
    expect(joinKeepsCablesApart(doc, ['a', 'b'])).toBe(true)
    const loop = make(run('a', [at(0), at(1000), at(1000, 1000)], data), add({ type: 'line', id: 'l', a: at(1000, 1000), b: at(0) }))
    const made = line(applyOps(loop, joinOps(loop, ['a', 'l'])!.ops), 'a')
    expect(made.closed).toBeUndefined()
    expect(made.points).toHaveLength(4)
  })

  it('is not taken apart into lines, which would lose the cable', () => {
    expect(canExplode(make(run('a', [at(0), at(1000)])).nodes.a)).toBe(false)
  })
})

describe('copying cable runs', () => {
  const installed: Partial<Cable> = { status: 'installed', measuredLength: 5000, installDate: '2026-01-02', testResult: { result: 'pass' }, from: { node: 'panel', port: '3' }, to: { node: 'jack', port: '1' } }
  const doc = make(add({ type: 'rect', id: 'panel', x: 0, y: 0, width: 1, height: 1 }), add({ type: 'rect', id: 'jack', x: 1000, y: 0, width: 1, height: 1 }), run('a', [at(0), at(1000)], installed))

  const fresh = { status: 'planned' }
  const noFacts = (cable: Cable) => {
    for (const key of ['measuredLength', 'installDate', 'testResult'] as const) expect(cable[key]).toBeUndefined()
  }

  it('makes a duplicate a new, planned cable that claims no port of objects not copied', () => {
    const made = clonesOps(doc, ['a', 'jack'], at(0, 500))
    const after = applyOps(doc, made.ops)
    const cable = line(after, made.copies.get('a')!).cable!
    expect(cable).toMatchObject({ id: 'C002', ...fresh, from: { node: 'panel' }, to: { node: made.copies.get('jack'), port: '1' } })
    expect(cable.from!.port).toBeUndefined()
    noFacts(cable)
    expect(line(after, 'a').cable).toMatchObject(installed)
  })

  it('numbers several copies made at once apart, and those of a page', () => {
    const two = applyOps(doc, [run('b', [at(0, 1), at(1, 1)], { id: 'C002' })])
    const after = applyOps(two, clonesOps(two, ['a', 'b'], at(0, 500)).ops)
    expect(runsOf(after).map((n) => n.cable!.id).sort()).toEqual(['C001', 'C002', 'C003', 'C004'])
    const paged = applyOps(two, duplicatePageOps(two, 'page_1', 'copy').ops)
    expect(runsOf(paged).map((n) => n.cable!.id).sort()).toEqual(['C001', 'C002', 'C003', 'C004'])
  })

  it('keeps a cut and pasted cable as it was, and renames a pasted copy', () => {
    const clip = copyNodes(doc, ['a'])
    expect(runsOf(clip)[0].cable).toEqual(line(doc, 'a').cable)
    const cut = applyOps(doc, [{ op: 'remove_node', id: 'a' }])
    expect(runsOf(pasteNodes(cut, clip, 'page_1', at(0)).doc)[0].cable).toEqual(line(doc, 'a').cable)
    const pasted = pasteNodes(doc, clip, 'page_1', at(0, 500))
    const cable = line(pasted.doc, pasted.ids[0]).cable!
    expect(cable).toMatchObject({ id: 'C002', ...fresh, from: { node: 'panel' }, to: { node: 'jack' } })
    noFacts(cable)
  })

  it('gives an offset copy its own ID', () => {
    const made = offsetOps(doc, doc.nodes.a, 100)!
    expect(line(applyOps(doc, made.ops), made.id).cable!.id).toBe('C002')
  })
})

describe('how a run is drawn', () => {
  const svg = (cable: Partial<Cable>, points = [at(0), at(4000)]) => toSVG(make(run('r', points, cable)), 'page_1', new Registry())

  it('has the line of its type, in print too, and its ID and type written along it', () => {
    const cat6 = svg({ type: 'Cat6' })
    const fibre = svg({ type: 'fiber', count: 2 })
    expect(cat6).toContain('C001 Cat6')
    expect(cat6).toContain('stroke-dasharray')
    expect(fibre).toContain('C001 fiber ×2')
    expect(/stroke-dasharray="([^"]+)"/.exec(cat6)![1]).not.toBe(/stroke-dasharray="([^"]+)"/.exec(fibre)![1])
  })

  it('tells every type from every other by its line', () => {
    const dashes = Object.values(CABLE_DASHES).map(String)
    expect(new Set(dashes).size).toBe(dashes.length)
  })

  it('writes the label upright however the route was drawn', () => {
    expect(svg({ type: 'Cat6' }, [at(4000), at(0)])).not.toContain('rotate(180')
  })
})
