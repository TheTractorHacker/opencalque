import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { applyOps, createDocument, newLevelOps, parseDocument, type Document, type Op } from '@opencalque/core'
import {
  cableLength,
  cableRuns,
  cableSchedule,
  cableScheduleCsv,
  cableTotals,
  cableWarnings,
  createCableRunOps,
  nextCableId,
  patchPanelReport,
  portsOf,
  updateCableRunOps,
  type Cable,
} from '../src/cables'

const FT = 304.8
const examples = new URL('../../../examples/', import.meta.url)
const house = () => parseDocument(JSON.parse(readFileSync(new URL('../fixtures/cables-house.opencalque', import.meta.url), 'utf8')))
const pageOfDoc = (doc: Document) => Object.values(doc.nodes).find((n) => n.type === 'page')!.id

/** A blank drawing with one run along X, `length` mm long. */
function one(length: number, cable: Partial<Cable> = {}) {
  const doc = createDocument()
  const made = createCableRunOps(doc, { parent: pageOfDoc(doc), points: [{ x: 0, y: 0 }, { x: length, y: 0 }], cable })
  const next = applyOps(doc, made.ops)
  return { doc: next, id: made.id, run: cableRuns(next)[0] }
}
const codes = (doc: Document) => cableWarnings(doc).map((w) => w.code)
const add = (doc: Document, input: Parameters<typeof createCableRunOps>[1]) => applyOps(doc, createCableRunOps(doc, input).ops)

describe('lengths', () => {
  test('45 ft horizontal + 12 ft vertical + 10% = 62.7 ft, by drop or by heights', () => {
    const drop = one(45 * FT, { drops: [{ at: 0, length: 12 * FT }], waste: 10 })
    const l = cableLength(drop.doc, drop.run)
    expect(l.routedMm! / FT).toBeCloseTo(57, 9)
    expect(l.purchaseMm! / FT).toBeCloseTo(62.7, 9)

    const doc = createDocument()
    const up = add(doc, { parent: pageOfDoc(doc), points: [{ x: 0, y: 0 }, { x: 45 * FT, y: 0 }, { x: 45 * FT, y: 0 }], cable: { z: [0, 0, 12 * FT], waste: 10 } })
    expect(cableLength(up, cableRuns(up)[0]).purchaseMm! / FT).toBeCloseTo(62.7, 9)
  })

  test('slopes are 3D, and a drop is never counted twice', () => {
    const slope = one(3000, { z: [0, 4000] })
    expect(cableLength(slope.doc, slope.run).routedMm).toBeCloseTo(5000)
    const both = one(3000, { z: [0, 4000], drops: [{ at: 1, length: 4000 }] })
    expect(cableLength(both.doc, both.run).routedMm).toBeCloseTo(7000)
    expect(codes(both.doc)).toContain('drop-overlaps-z')
  })

  test('service loop, waste, bundle and measured length stay apart', () => {
    const run = one(10_000, { count: 4, serviceLoop: 2000, waste: 10 })
    expect(cableLength(run.doc, run.run)).toMatchObject({ routedMm: 10_000, measuredMm: null, serviceLoopMm: 2000, basis: 'estimated' })
    expect(cableLength(run.doc, run.run).purchaseMm).toBeCloseTo(52_800)
    const built = one(10_000, { count: 4, serviceLoop: 2000, waste: 10, measuredLength: 14_000 })
    expect(cableLength(built.doc, built.run)).toMatchObject({ routedMm: 10_000, basis: 'measured' })
    expect(cableLength(built.doc, built.run).purchaseMm).toBeCloseTo(61_600)
  })

  test('nothing missing is taken as zero', () => {
    const plain = one(1000)
    expect(cableLength(plain.doc, plain.run)).toMatchObject({ serviceLoopMm: null, wastePercent: null })
    const gap = one(3000, { z: [0, null] })
    expect(cableLength(gap.doc, gap.run).partial).toBe(true)
    expect(codes(gap.doc)).toContain('z-incomplete')
  })

  test('an unscaled plan gives no estimate; a traced one is flagged', () => {
    const run = one(1000)
    const page = pageOfDoc(run.doc)
    const unscaled = applyOps(run.doc, [{ op: 'update_node', id: page, patch: { meta: { homeos: { scale: 'unscaled' } } } }])
    expect(cableLength(unscaled, run.run)).toMatchObject({ routedMm: null, horizontalMm: null, purchaseMm: null })
    expect(codes(unscaled)).toContain('unresolved-length')
    expect(cableTotals(unscaled).all).toMatchObject({ estimatedMm: null, purchaseMm: null, unresolvedCables: 1 })
    const traced = applyOps(run.doc, [
      { op: 'add_asset', asset: { id: 'pic', mime: 'image/png', data: 'AA==' } },
      { op: 'add_node', node: { type: 'image', parent: page, asset: 'pic', x: 0, y: 0, width: 100, height: 100 } },
    ])
    expect(codes(traced)).toContain('scale-unverified')
  })

  test('the 90 m advisory is for copper Ethernet only', () => {
    expect(codes(one(95_000, { type: 'Cat6' }).doc)).toContain('copper-length')
    expect(codes(one(95_000, { type: 'fiber' }).doc)).not.toContain('copper-length')
    expect(codes(one(89_000, { type: 'Cat6', serviceLoop: 2000 }).doc)).toContain('copper-length')
  })
})

describe('the sample house', () => {
  test('schedule, rooms, rack and ports', () => {
    const doc = house()
    const [row] = cableSchedule(doc, { labelFormat: '{id} {fromRoom} > {to}:{toPort} {colour} {nope}' })
    expect(row).toMatchObject({ fromRoom: 'Office', toRoom: 'Utility', racks: ['rack'], label: 'C001 Office > Panel A:1 ? {nope}' })
    expect(row.length.routedMm).toBeCloseTo(6500 + 3900)
    const totals = cableTotals(doc)
    expect(totals.byRoom.map((t) => t.label)).toEqual(['Page 1: Office', 'Page 1: Utility'])
    expect(totals.byRack).toMatchObject([{ label: 'Rack A', cables: 1 }])
    const [panel] = patchPanelReport(doc)
    expect(panel).toMatchObject({ ports: 12, portsAssumed: false, occupied: [{ port: '1', cableId: 'C001' }] })
    expect(panel.unassigned).toHaveLength(11)
    expect(cableWarnings(doc)).toEqual([])
  })

  test('overlapping routes and bundles count every cable', () => {
    let doc = house()
    const first = cableRuns(doc)[0]
    doc = add(doc, { parent: first.rootId, points: first.node.points, cable: { type: 'Cat6', count: 4, to: { node: 'panel', port: '2-5' }, from: { node: 'jack' } } })
    expect(cableTotals(doc).byType).toMatchObject([{ key: 'Cat6', routes: 2, cables: 5 }])
    expect(patchPanelReport(doc)[0].unassigned).toEqual([6, 7, 8, 9, 10, 11, 12])
    expect(codes(doc)).toEqual([])
  })

  test('port double use, out of range, and retired cables', () => {
    let doc = house()
    const { parent, points } = { parent: cableRuns(doc)[0].rootId, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }
    doc = add(doc, { parent, points, cable: { from: { node: 'jack' }, to: { node: 'panel', port: '01' } } })
    expect(codes(doc).filter((c) => c === 'port-double-use')).toHaveLength(2)
    const second = cableRuns(doc)[1]
    const retired = applyOps(doc, updateCableRunOps(doc, second.id, { cable: { status: 'retired' } }).ops)
    expect(codes(retired)).not.toContain('port-double-use')
    expect(cableTotals(retired).byStatus.find((t) => t.key === 'retired')!.purchaseMm).toBeNull()
    const far = applyOps(doc, updateCableRunOps(doc, second.id, { cable: { to: { node: 'panel', port: '99' } } }).ops)
    expect(codes(far)).toContain('port-out-of-range')
  })

  test('disconnected ends', () => {
    let doc = applyOps(house(), [{ op: 'remove_node', id: 'jack' }])
    expect(codes(doc)).toContain('endpoint-deleted')
    expect(cableSchedule(doc)[0].from).toBe('(deleted)')
    // The rest of a disconnected run can still be changed.
    doc = applyOps(doc, updateCableRunOps(doc, 'run1', { cable: { status: 'installed', from: null } }).ops)
    expect(codes(doc)).toContain('missing-endpoint')
    expect(cableRuns(doc)[0].cable.from).toBeUndefined()
  })

  test('levels are totalled apart', () => {
    let doc = house()
    const level = newLevelOps(doc, pageOfDoc(doc), (n) => `L${n}`)
    doc = applyOps(doc, level.ops)
    doc = add(doc, { parent: level.id, points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }], cable: { from: { node: 'panel', port: '2' } } })
    expect(cableTotals(doc).byFloor.map((t) => [t.label, t.cables])).toEqual([['Page 1 / L0', 1], ['Page 1 / L1', 1]])
    expect(codes(doc)).toContain('endpoint-other-level')
  })
})

describe('invalid data', () => {
  test('ops refuse it', () => {
    const { doc, id } = one(1000, { id: 'C001' })
    const parent = pageOfDoc(doc)
    const points = [{ x: 0, y: 0 }, { x: 1, y: 0 }]
    const bad = (cable: Record<string, unknown>) => () => createCableRunOps(doc, { parent, points, cable })
    expect(bad({ id: 'c001' })).toThrow(/already used/)
    expect(bad({ type: 'Cat7' })).toThrow()
    expect(bad({ installDate: '2026-02-30' })).toThrow()
    expect(bad({ z: [0] })).toThrow()
    expect(bad({ count: 0 })).toThrow()
    expect(bad({ waste: -1 })).toThrow()
    expect(bad({ from: { node: 'nothing' } })).toThrow()
    expect(() => updateCableRunOps(doc, id, { points: [{ x: 0, y: 0 }] })).toThrow()
    expect(() => updateCableRunOps(doc, parent, {})).toThrow()
  })

  test('what a drawing already holds is reported, and unknown properties kept', () => {
    const { doc } = one(1000, { id: 'C001' })
    const raw = JSON.parse(JSON.stringify(doc))
    const run = Object.values(raw.nodes as Record<string, { cable?: Record<string, unknown> }>).find((n) => n.cable)!
    Object.assign(run.cable!, { type: 'Cat9', later: 'kept' })
    raw.nodes.copy = { ...run, id: 'copy' }
    const read = parseDocument(raw)
    expect(cableRuns(read)[0].cable).toMatchObject({ later: 'kept' })
    expect(codes(read)).toEqual(expect.arrayContaining(['duplicate-id', 'invalid-value', 'missing-endpoint']))
  })

  test('port labels', () => {
    expect(portsOf('5-7')).toEqual(['5', '6', '7'])
    expect(portsOf('1, 03')).toEqual(['1', '3'])
    expect(portsOf(' ')).toEqual([])
  })
})

test('next free ID', () => {
  expect(nextCableId(createDocument())).toBe('C001')
  expect(nextCableId(one(10, { id: 'C041' }).doc)).toBe('C042')
  expect(nextCableId(one(10, { id: 'C041' }).doc, 'AP-', 2)).toBe('AP-01')
})

test('CSV converts units without changing the drawing, and escapes', () => {
  const { doc } = one(10 * FT, { notes: 'a, "b"', colour: '=1+1' })
  const before = JSON.stringify(doc)
  const [head, row] = cableScheduleCsv(doc, { unit: 'ft', includePrivate: true }).split('\r\n')
  expect(head).toContain('Estimated routed each (ft)')
  expect(row).toContain(',10.0,')
  expect(row).toContain("'=1+1")
  expect(row).toContain('"a, ""b"""')
  expect(cableScheduleCsv(doc).split('\r\n')[1]).toContain(',3.0,')
  expect(JSON.stringify(doc)).toBe(before)
})

test('drawings from before cables still parse and have no runs', () => {
  const files = readdirSync(examples).filter((f) => f.endsWith('.opencalque'))
  expect(files.length).toBeGreaterThan(0)
  for (const file of files) {
    const doc = parseDocument(JSON.parse(readFileSync(new URL(file, examples), 'utf8')))
    expect(cableRuns(doc)).toEqual([])
    expect(cableTotals(doc).all).toMatchObject({ routes: 0, purchaseMm: null })
  }
})

describe('nothing unknown is presented as known', () => {
  test('a run that says nothing of heights has no vertical, and its estimate is a lower bound', () => {
    for (const cable of [{}, { z: [null, null] }]) {
      const run = one(1000, cable)
      expect(cableLength(run.doc, run.run)).toMatchObject({ horizontalMm: 1000, verticalMm: null, routedMm: 1000, partial: true })
    }
    // Level heights, or a drop of nothing, do say there is no vertical.
    for (const cable of [{ z: [2700, 2700] }, { drops: [{ at: 0, length: 0 }] }]) {
      const run = one(1000, cable)
      expect(cableLength(run.doc, run.run)).toMatchObject({ verticalMm: 0, partial: false })
    }
  })

  test('totals say how many cables are only a lower bound', () => {
    let { doc } = one(1000, { count: 3 })
    doc = add(doc, { parent: pageOfDoc(doc), points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], cable: { drops: [{ at: 0, length: 5 }] } })
    expect(cableTotals(doc).all).toMatchObject({ cables: 4, partialCables: 3 })
  })

  test('a slope left out beside a drop leaves a lower bound', () => {
    const both = one(3000, { z: [0, 4000], drops: [{ at: 1, length: 4000 }] })
    expect(cableLength(both.doc, both.run).partial).toBe(true)
  })

  test('a picture inside a group, and a scale it does not know, are not taken as drawn', () => {
    const run = one(1000)
    const parent = pageOfDoc(run.doc)
    const grouped = applyOps(run.doc, [
      { op: 'add_asset', asset: { id: 'pic', mime: 'image/png', data: 'AA==' } },
      { op: 'add_node', node: { type: 'group', id: 'g', parent } },
      { op: 'add_node', node: { type: 'image', parent: 'g', asset: 'pic', x: 0, y: 0, width: 100, height: 100 } },
    ])
    expect(cableLength(grouped, run.run).scale).toBe('unverified')
    const meta = (scale: string) => applyOps(run.doc, [{ op: 'update_node', id: parent, patch: { meta: { homeos: { scale } } } }])
    expect(cableLength(meta('unverified'), run.run).scale).toBe('unverified')
    expect(cableLength(meta('none'), run.run)).toMatchObject({ scale: 'unknown', routedMm: null })
  })

  test('two rooms of one name are totalled apart', () => {
    let doc = applyOps(house(), [{ op: 'update_node', id: 'r2', patch: { name: 'Office' } }])
    expect(cableTotals(doc).byRoom.map((t) => [t.label, t.cables])).toEqual([['Page 1: Office', 1], ['Page 1: Office', 1]])
  })

  test('an end naming no object is deleted, whatever its id spells', () => {
    const doc = createDocument()
    const run = applyOps(doc, [{ op: 'add_node', node: { type: 'polyline', parent: pageOfDoc(doc), points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], cable: { id: 'C1', from: { node: 'constructor' } } } }])
    expect(cableSchedule(run)[0].from).toBe('(deleted)')
    expect(codes(run)).toContain('endpoint-deleted')
  })

  test('a port named twice is one port', () => {
    expect(portsOf('1,1,1-2')).toEqual(['1', '2'])
  })
})

describe('input from a command line', () => {
  test('a unit or a scale that is none is refused, not turned into numbers', () => {
    const { doc, run } = one(1000)
    expect(() => cableScheduleCsv(doc, { unit: 'mm' as 'm' })).toThrow(/unit/)
    expect(() => cableLength(doc, run, { scale: 'none' as 'drawn' })).toThrow(/scale/)
    expect(cableScheduleCsv(doc, { decimals: NaN }).split('\r\n')[1]).toContain(',1.0,')
  })

  test('a text that starts with a line break cannot hide a formula', () => {
    const { doc } = one(1000, { notes: '\n=1+1' })
    expect(cableScheduleCsv(doc, { includePrivate: true })).toContain('"\'\n=1+1"')
    // Notes are private: left out unless asked for.
    expect(cableScheduleCsv(doc)).not.toContain('=1+1')
    expect(cableScheduleCsv(doc).split('\r\n')[0]).not.toContain('Notes')
  })
})

describe('changing a run', () => {
  /** A run holding what this version would not write: a newer type, a repeated ID, heights of another route. */
  function odd() {
    const { doc } = one(1000, { id: 'C001' })
    const parent = pageOfDoc(doc)
    const node = { type: 'polyline' as const, id: 'odd', parent, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], cable: { id: 'C001', type: 'Cat9', z: [0, 0, 0] } }
    return applyOps(doc, [{ op: 'add_node', node }])
  }

  test('what it already holds does not stop other changes', () => {
    const doc = odd()
    const next = applyOps(doc, updateCableRunOps(doc, 'odd', { cable: { status: 'installed' } }).ops)
    expect(cableRuns(next).find((r) => r.id === 'odd')!.cable).toMatchObject({ type: 'Cat9', status: 'installed' })
    // A form that sends back what is there changes nothing.
    expect(() => updateCableRunOps(doc, 'odd', { cable: { id: 'C001', type: 'Cat9', status: 'planned' } })).not.toThrow()
    expect(() => updateCableRunOps(doc, 'odd', { cable: { type: 'Cat8' } })).toThrow()
    expect(() => updateCableRunOps(doc, 'odd', { cable: { z: [0] } })).toThrow()
    expect(() => updateCableRunOps(doc, 'odd', { cable: { id: 'c001' } })).toThrow(/already used/)
  })

  test('moving the points of a plain line does not make it a run', () => {
    const doc = createDocument()
    const line = applyOps(doc, [{ op: 'add_node', node: { type: 'polyline', id: 'p', parent: pageOfDoc(doc), points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] } }])
    const moved = applyOps(line, updateCableRunOps(line, 'p', { points: [{ x: 0, y: 0 }, { x: 2, y: 0 }] }).ops)
    expect(cableRuns(moved)).toEqual([])
  })

  test('an unknown test result or test date is refused and reported', () => {
    const { doc, id } = one(1000)
    expect(() => updateCableRunOps(doc, id, { cable: { testResult: { result: 'ok' } } })).toThrow()
    expect(() => updateCableRunOps(doc, id, { cable: { testResult: { result: 'pass', date: 'yesterday' } } })).toThrow()
    const held = applyOps(doc, [{ op: 'update_node', id, patch: { cable: { id: 'C001', testResult: { result: 'ok' } } } }])
    expect(codes(held)).toContain('invalid-value')
  })

  test('a run is not drawn in a view', () => {
    const doc = createDocument()
    const view = applyOps(doc, [{ op: 'add_node', node: { type: 'planview', id: 'v', parent: pageOfDoc(doc), x: 0, y: 0, area: { x: 0, y: 0, width: 10, height: 10 } } }])
    expect(() => createCableRunOps(view, { parent: 'v', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], cable: {} })).toThrow(/page, level or group/)
    // One already there is reported.
    const held = applyOps(view, [{ op: 'add_node', node: { type: 'polyline', parent: 'v', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], cable: { id: 'C9' } } }])
    expect(codes(held)).toContain('run-in-view')
  })
})

test('a device with no name goes by what the caller calls its kind', () => {
  const doc = house()
  const panel = patchPanelReport(doc, { kindName: () => 'Kind' })[0]
  const node = doc.nodes[panel.nodeId]
  expect(panel.name).toBe(node.name ?? ((node as { props: { assetId?: string } }).props.assetId || 'Kind'))
  const bare = applyOps(doc, [{ op: 'update_node', id: panel.nodeId, patch: { name: '', props: { ...(node as { props: object }).props, assetId: '' } } }])
  expect(patchPanelReport(bare, { kindName: (kind) => `a ${kind}` })[0].name).toBe('a tech.patchpanel')
  expect(cableSchedule(bare, { kindName: () => 'Patch panel' }).some((r) => r.from === 'Patch panel' || r.to === 'Patch panel')).toBe(true)
})
