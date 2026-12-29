import { describe, expect, it } from 'vitest'
import { applyEdit, checkDrawing, clonesOps, createDocument, offSill, windowPlaceAt, declarativeExtension, flipThroughOps, massing, nextRackUnit, rackContents, rackUnderPoint, windowOfUnit, type Document, type NodeOf, type Op } from '@opencalque/core'
import { standardRegistry } from '../src'

/* Equipment in racks and units in windows: both tied by where they are, kept there by `applyEdit`. */

const registry = standardRegistry()
const edit = (doc: Document, ...ops: Op[]) => applyEdit(doc, ops, registry).doc
const add = (id: string, kind: string, x: number, y: number, props: Record<string, unknown> = {}): Op => ({ op: 'add_node', node: { id, type: 'parametric', parent: 'page_1', kind, props, x, y } })
const of = (doc: Document, id: string) => doc.nodes[id] as NodeOf<'parametric'>
const patch = (id: string, change: Record<string, unknown>): Op => ({ op: 'update_node', id, patch: change })

const racked = () => edit(edit(createDocument(), add('r', 'tech.rack', 0, 0)), add('a', 'tech.server', 30, 20), add('b', 'tech.server', 0, 0))

describe('equipment in a rack', () => {
  it('takes the lowest free units where it is put, at their height, its front behind the front of the rack', () => {
    const doc = racked()
    expect([of(doc, 'a').props.rackU, of(doc, 'b').props.rackU]).toEqual([1, 3])
    expect([of(doc, 'a').z, of(doc, 'b').z]).toEqual([83, 171.9])
    expect(of(doc, 'a')).toMatchObject({ x: 0, y: 0 })
    expect(rackContents(doc, of(doc, 'r'), registry).map((c) => c.node.id)).toEqual(['a', 'b'])
  })

  it('goes where the rack goes, turned with it', () => {
    const doc = edit(racked(), patch('r', { x: 2000, y: 1000, rotation: 90 }))
    expect(of(doc, 'b')).toMatchObject({ x: 2000, y: 1000, rotation: 90, z: 171.9 })
    expect(rackContents(doc, of(doc, 'r'), registry)).toHaveLength(2)
  })

  it('goes to another unit when given one, and down to the floor when dragged out or the rack removed', () => {
    const moved = edit(racked(), patch('a', { props: { ...of(racked(), 'a').props, rackU: 10 } }))
    expect(of(moved, 'a').z).toBe(483.05)
    const out = edit(moved, patch('a', { x: 3000 }))
    expect([of(out, 'a').z, of(out, 'a').props.rackU]).toEqual([undefined, 0])
    const gone = edit(moved, { op: 'remove_node', id: 'r' })
    expect([of(gone, 'b').z, of(gone, 'b').props.rackU]).toEqual([undefined, 0])
  })

  it('keeps its units in a copy of the rack with its contents', () => {
    const doc = racked()
    const copy = (id: string, as: string): Op => ({ op: 'add_node', node: { ...of(doc, id), id: as, order: undefined, x: of(doc, id).x + 2000 } })
    const both = edit(doc, copy('r', 'r2'), copy('a', 'a2'), copy('b', 'b2'))
    expect(rackContents(both, of(both, 'r2'), registry).map((c) => [c.node.id, c.u])).toEqual([['a2', 1], ['b2', 3]])
    expect(rackContents(both, of(both, 'r'), registry)).toHaveLength(2)
  })

  it('keeps each its own where a copy of the rack is laid over it', () => {
    const doc = racked()
    const { ops, copies } = clonesOps(doc, ['r', 'a', 'b'], { x: 200, y: 200 })
    const both = edit(doc, ...ops)
    const held = (id: string) => rackContents(both, of(both, id), registry).map((c) => [c.node.id, c.u])
    expect(held('r')).toEqual([['a', 1], ['b', 3]])
    expect(held(copies.get('r')!)).toEqual([[copies.get('a'), 1], [copies.get('b'), 3]])
    // The original moved takes its own gear, and deleted puts it down.
    const moved = edit(both, patch('r', { x: -3000 }))
    expect([of(moved, 'a').x, of(moved, 'b').x]).toEqual([-3000, -3000])
    const gone = edit(both, { op: 'remove_node', id: 'r' })
    expect([of(gone, 'a').z, of(gone, 'b').z]).toEqual([undefined, undefined])
    expect(rackContents(gone, of(gone, copies.get('r')!), registry)).toHaveLength(2)
  })

  it('finds the next free unit up or down, past what is there', () => {
    const doc = racked()
    expect(nextRackUnit(doc, of(doc, 'r'), registry, of(doc, 'a'), 1)).toBe(5)
    expect(nextRackUnit(doc, of(doc, 'r'), registry, of(doc, 'a'), -1)).toBeNull()
    expect(rackUnderPoint(doc, 'page_1', { x: 100, y: 100 }, registry)?.id).toBe('r')
    expect(rackUnderPoint(doc, 'page_1', { x: 900, y: 0 }, registry)).toBeNull()
  })

  it('reports two things given the same units', () => {
    const doc = racked()
    expect(checkDrawing(doc, registry).map((p) => p.kind)).not.toContain('rack-overlap')
    const clash = edit(doc, patch('b', { props: { ...of(doc, 'b').props, rackU: 2 } }))
    expect(checkDrawing(clash, registry).filter((p) => p.kind === 'rack-overlap')).toMatchObject([{ nodes: ['a', 'b'] }])
  })

  it('rises with a rack of more units, which is taller', () => {
    const def = registry.parametric.get('tech.rack')!
    expect(def.height!(registry.resolveProps(def, {}))).toBeCloseTo(1199.8)
    expect(def.height!(registry.resolveProps(def, { units: 42 }))).toBeCloseTo(1999.9)
  })
})

/** A wall along X, 200 thick, with a window of 1200 from 2000, its sill at 900; the room below it. */
const walled = () =>
  edit(createDocument(), { op: 'add_node', node: { id: 'w', type: 'wall', parent: 'page_1', a: { x: 0, y: 0 }, b: { x: 6000, y: 0 }, thickness: 200 } as never }, add('win', 'arch.window', 2000, 0, { width: 1200, height: 1200, sillHeight: 900 }))

describe('a window air conditioner', () => {
  const seated = () => edit(walled(), add('ac', 'tech.windowac', 2100, 100))

  it('put in front of a window, sits on its sill, within it', () => {
    const doc = seated()
    expect(windowOfUnit(doc, of(doc, 'ac'), registry)?.window.id).toBe('win')
    expect(of(doc, 'ac')).toMatchObject({ x: 2300, y: 100, z: 1100 })
  })

  it('goes with its window, along the wall and up', () => {
    const doc = edit(seated(), patch('win', { x: 3000, props: { ...of(walled(), 'win').props, sillHeight: 1000 } }))
    expect(of(doc, 'ac')).toMatchObject({ x: 3300, y: 100, z: 1200 })
  })

  /** A closed room below the window's wall (towards +Y), so that +Y is indoors. */
  const house = () => {
    const wall = (id: string, a: [number, number], b: [number, number]): Op => ({ op: 'add_node', node: { id, type: 'wall', parent: 'page_1', a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, thickness: 200 } as never })
    return edit(walled(), wall('e', [6000, 0], [6000, 4000]), wall('s', [6000, 4000], [0, 4000]), wall('o', [0, 4000], [0, 0]))
  }

  it('faces indoors when put into a window from outside, and turns over when asked', () => {
    // Put on the outer face, it is turned to the room.
    const put = edit(house(), { op: 'add_node', node: { id: 'ac', type: 'parametric', parent: 'page_1', kind: 'tech.windowac', props: {}, x: 2100, y: -100, rotation: 180 } })
    expect(of(put, 'ac')).toMatchObject({ y: 100, rotation: 0, z: 1100 })
    const turned = edit(put, ...flipThroughOps(put, of(put, 'ac'), registry))
    expect(of(turned, 'ac')).toMatchObject({ x: 2300, y: -100, rotation: 180 })
    expect(windowOfUnit(turned, of(turned, 'ac'), registry)?.window.id).toBe('win')
    // Slid within its window, it stays on the side it was turned to.
    expect(of(edit(turned, patch('ac', { x: 2500 })), 'ac')).toMatchObject({ y: -100 })
  })

  it('stays in its window when the wall is moved or stretched', () => {
    const doc = edit(house(), add('ac', 'tech.windowac', 2100, 100))
    const gap = (d: Document) => [of(d, 'ac').x - of(d, 'win').x, of(d, 'ac').y - of(d, 'win').y]
    const before = gap(doc)
    for (const change of [{ a: { x: 0, y: -500 }, b: { x: 6000, y: -500 } }, { a: { x: -900, y: 0 } }, { a: { x: 6000, y: 0 }, b: { x: 0, y: 0 } }]) {
      const after = edit(doc, patch('w', change))
      expect(windowOfUnit(after, of(after, 'ac'), registry)?.window.id).toBe('win')
      expect(gap(after)[0]).toBeCloseTo(before[0])
      expect(gap(after)[1]).toBeCloseTo(before[1])
    }
  })

  it('cuts the window and the wall round its body in 3D, and nothing where there is none', () => {
    const doc = seated()
    // Whether anything of the wall or window is where the body goes through, at the middle of the wall.
    const filled = (d: Document) =>
      massing(d, 'page_1', registry).some((s) => s.node !== 'ac' && s.role !== 'ceiling' && s.role !== 'slab' && s.bottom < 1100 && s.top > 1100 && Math.min(...s.outline.map((p) => p.x)) < 2300 && Math.max(...s.outline.map((p) => p.x)) > 2300 && Math.min(...s.outline.map((p) => p.y)) < 90)
    expect(filled(walled())).toBe(true)
    expect(filled(doc)).toBe(false)
  })
})

describe('a slab sloped by its corners', () => {
  it('is given its heights point for point', () => {
    const extension = declarativeExtension({
      format: 'opencalque-extension', formatVersion: 1, id: 't', name: 't', version: '1',
      objects: [{ kind: 't.vane', label: 'Vane', params: [], draw: [{ path: [[0, 0], [100, 0]] }], solids: [{ path: [[0, 0], [100, 0], [100, 50], [0, 50]], bottom: 0, top: 0, bottoms: [10, 10, 40, 40], tops: [15, 15, 45, 45] }] }],
    })
    let solids: unknown
    extension.activate({ registerParametric: (kind: { solids?: (p: object, e: object) => unknown }) => (solids = kind.solids!({}, {})) } as never)
    expect(solids).toMatchObject([{ bottom: 10, top: 45, bottoms: [10, 10, 40, 40], tops: [15, 15, 45, 45] }])
  })
})

describe('a ceiling fan’s pitched blades', () => {
  it('hang from the ceiling with the rest of it, their slopes too', () => {
    const doc = edit(createDocument(), add('f', 'tech.ceilingfan', 0, 0))
    const solids = massing(doc, 'page_1', registry).filter((s) => s.node === 'f')
    const top = Math.max(...solids.map((s) => s.top))
    const heights = solids.flatMap((s) => [s.bottom, s.top, ...(s.bottoms ?? []), ...(s.tops ?? [])])
    expect(solids.some((s) => s.tops)).toBe(true)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(top - 300)
  })
})

describe('a device fixed on a wall', () => {
  it('is raised from its underside, half its height under the height it is fixed at', () => {
    const doc = edit(createDocument(), add('ac', 'tech.windowac', 0, 0), add('m', 'tech.modem', 2000, 0))
    const across = (id: string) => massing(doc, 'page_1', registry).filter((s) => s.node === id).reduce(([low, high], s) => [Math.min(low, s.bottom), Math.max(high, s.top)], [Infinity, -Infinity])
    expect([across('ac'), across('m')]).toEqual([[1000, 1400], [1100, 1300]])
  })
})

describe('what no longer fits', () => {
  it('is left unmounted when a rack gets fewer units, not stacked inside another', () => {
    const full = edit(racked(), add('c', 'tech.server', 0, 0), add('d', 'tech.server', 0, 0))
    const small = edit(full, patch('r', { props: { rackUnits: 4 } }), patch('r', { props: { units: 4 } }))
    expect(['a', 'b', 'c', 'd'].map((id) => of(small, id).props.rackU)).toEqual([1, 3, 0, 0])
    expect(checkDrawing(small, registry).map((p) => p.kind)).not.toContain('rack-overlap')
  })
})

describe('a window unit and its window', () => {
  const house = () => {
    let doc = createDocument()
    const wall = (id: string, a: [number, number], b: [number, number]): Op => ({ op: 'add_node', node: { id, type: 'wall', parent: 'page_1', a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, thickness: 200 } })
    doc = edit(doc, wall('n', [0, 0], [8000, 0]), wall('e', [8000, 0], [8000, 4000]), wall('s', [8000, 4000], [0, 4000]), wall('w', [0, 4000], [0, 0]))
    return edit(doc, add('one', 'arch.window', 2000, 0, { width: 750, sillHeight: 800 }), add('two', 'arch.window', 3200, 0, { width: 750, sillHeight: 800 }))
  }
  const unit = { kind: 'tech.windowac', props: {} }

  it('is placed at the pointer anywhere over a window, at none elsewhere', () => {
    const doc = house()
    for (const x of [2010, 2375, 2740]) expect(windowPlaceAt(doc, 'page_1', registry, unit, { x, y: 60 }, 300)).toMatchObject({ x })
    expect(windowPlaceAt(doc, 'page_1', registry, unit, { x: 2900, y: 60 }, 300)).toBeNull()
    expect(windowPlaceAt(doc, 'page_1', registry, unit, { x: 2375, y: 2000 }, 300)).toBeNull()
    // Seated within the window it is over, not the next.
    const placed = edit(doc, add('ac', 'tech.windowac', 2740, 100))
    expect(windowOfUnit(placed, of(placed, 'ac'), registry)?.window.id).toBe('one')
  })

  it('says when one in a window is not on its sill', () => {
    const doc = edit(house(), add('ac', 'tech.windowac', 2375, 100))
    expect(offSill(doc, of(doc, 'ac'), registry)).toBeNull()
    // As a drawing made before units were seated has it: no height of its own.
    const old = edit(doc, patch('ac', { z: null }))
    expect(offSill(old, of(old, 'ac'), registry)).toBe(1000)
  })
})
