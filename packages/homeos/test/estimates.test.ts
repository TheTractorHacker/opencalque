import { applyOps, createDocument, type Document, type Op } from '@opencalque/core'
import { standardRegistry } from '@opencalque/warehouse'
import { describe, expect, it } from 'vitest'
import { compareEstimates, estimate, ESTIMATE_LABEL, isStale, missingInputs, placedEquipment, wizardInputs } from '../src/estimates'
import { createScenario, parseScenario, ScenarioError, updateScenario } from '../src/scenario'

const registry = standardRegistry()

const wall = (id: string, ax: number, ay: number, bx: number, by: number): Op => ({ op: 'add_node', node: { type: 'wall', id, parent: 'page_1', a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 200 } })
const room = (id: string, x: number, y: number): Op => ({ op: 'add_node', node: { type: 'room', id, parent: 'page_1', name: id, x, y } })
const thing = (id: string, kind: string, x: number, y: number, props: Record<string, unknown> = {}, rotation = 0): Op => ({ op: 'add_node', node: { type: 'parametric', id, parent: 'page_1', kind, x, y, rotation, props } })

/** Two rooms of 4 × 3 m inside 200 mm walls; the left one has a window on top and a door on the left. */
function house(extra: Op[] = []): Document {
  return applyOps(createDocument(), [
    wall('top', 0, 0, 8400, 0),
    wall('right', 8400, 0, 8400, 3200),
    wall('bottom', 8400, 3200, 0, 3200),
    wall('left', 0, 3200, 0, 0),
    wall('mid', 4200, 0, 4200, 3200),
    room('a', 2000, 1500),
    room('b', 6000, 1500),
    thing('win', 'arch.window', 1000, 0, { width: 1200, height: 1250 }),
    thing('door', 'arch.door', 0, 1000, { width: 900, height: 2040 }, 90),
    ...extra,
  ])
}
const cold = createScenario('winter', { outdoor: { tempC: -5 } })
const a = (doc: Document, scenario = cold) => estimate(doc, registry, scenario).rooms.find((r) => r.roomId === 'a')!

describe('estimates', () => {
  it('matches a heating case worked out by hand', () => {
    const r = a(house())
    expect(r.floorAreaM2).toBeCloseTo(12, 3)
    expect(r.ceilingHeightSource).toBe('default')
    expect(r.volumeM3).toBeCloseTo(28.8, 3)
    expect(r.exteriorWallLengthM).toBeCloseTo(11, 2)
    expect(r.interiorWallLengthM).toBeCloseTo(3, 2)
    expect(r.windowAreaM2).toBeCloseTo(1.5, 4)
    expect(r.exteriorDoorAreaM2).toBeCloseTo(1.836, 4)
    expect(r.exteriorWallAreaM2).toBeCloseTo(11 * 2.4 - 1.5 - 1.836, 2)
    // ΔT 25: walls 0.5×23.064, window 2.8×1.5, door 2×1.836, ceiling 0.35×12, air 0.33×0.5×28.8.
    const watts = 25 * (0.5 * 23.064 + 2.8 * 1.5 + 2 * 1.836 + 0.35 * 12 + 0.33 * 0.5 * 28.8)
    expect(watts).toBeCloseTo(708.9, 6)
    expect(r.heatingLoss.watts).toBeCloseTo(watts, 1)
    expect(r.heatingLoss.btuh).toBeCloseTo(watts * 3.412, 0)
    expect(r.heatingLoss.complete).toBe(true)
    expect(r.heating).toMatchObject({ verdict: 'short', installedBtuh: 0, note: 'no heating equipment placed' })
    expect(estimate(house(), registry, cold).label).toBe(ESTIMATE_LABEL)
  })

  it('matches a cooling case worked out by hand, and leaves missing loads out rather than at zero', () => {
    const hot = createScenario('summer', { outdoor: { tempC: 34 } })
    const partial = a(house(), hot).coolingGain
    expect(partial.complete).toBe(false)
    expect(partial.components.people).toBeNull()
    expect(partial.excluded).toContain('people load not given')
    const full = a(house(), updateScenario(hot, { loads: { a: { people: 2, lightingW: 40, equipmentW: 100, serverW: 0 } } })).coolingGain
    const watts = 10 * (0.5 * 23.064 + 2.8 * 1.5 + 2 * 1.836 + 0.35 * 12 + 0.33 * 0.5 * 28.8) + 150 + 40 + 100 + 150 * 1.5
    expect(full.watts).toBeCloseTo(watts, 1)
    expect(full.complete).toBe(true)
  })

  it('computes no load without an outdoor temperature, and lists it as missing', () => {
    const scenario = createScenario('empty')
    const r = a(house(), scenario)
    expect(r.heatingLoss.watts).toBeNull()
    expect(r.heating.verdict).toBe('unknown')
    const missing = missingInputs(house(), registry, scenario).map((i) => i.key)
    expect(missing).toContain('outdoor.tempC')
    expect(missing).toContain('loads.a.people')
    const inputs = wizardInputs(house(), registry, createScenario('m', { outdoor: { tempC: 1 }, measured: ['outdoor.tempC'] }))
    expect(inputs.find((i) => i.key === 'outdoor.tempC')).toMatchObject({ status: 'provided', basis: 'measured' })
    expect(inputs.find((i) => i.key === 'envelope.wallU')).toMatchObject({ status: 'default', basis: 'default', value: 0.5 })
  })

  it('marks the totals as a lower bound where an enclosed space has no room name', () => {
    const named = estimate(house(), registry, cold)
    expect(named.totals.heatingLoss.excluded).toEqual([])
    const unnamed = estimate(applyOps(house(), [{ op: 'remove_node', id: 'b' }]), registry, cold)
    expect(unnamed.totals.heatingLoss).toMatchObject({ complete: false, excluded: ['enclosed spaces with no room name'] })
    expect(unnamed.totals.heating.verdict).not.toBe('meets')
    expect(unnamed.warnings.join()).toContain('1 enclosed space(s) with no room name (12.0 m²)')
  })

  it('takes airflow and capacity only from what states them', () => {
    const doc = house([thing('ac', 'tech.windowac', 2000, 1500, { capacityBtuh: 8000 })])
    const r = a(doc)
    expect(r.equipmentIds).toEqual(['ac'])
    expect(r.airChangesPerHour).toBeNull()
    expect(r.cooling.installedBtuh).toBe(8000)
    const vent = house([thing('v', 'tech.supplyvent', 2000, 1500, { airflowCfm: 100 })])
    expect(a(vent).airChangesPerHour).toBeCloseTo((100 * 1.69901) / 28.8, 3)
    expect(a(vent).heating).toMatchObject({ verdict: 'unknown', shortfallBtuh: null })
  })

  it('does not judge capacity that is not stated, and estimates a space heater from its watts', () => {
    const unknown = a(house([thing('r', 'tech.heater', 2000, 1500)])).heating
    expect(unknown).toMatchObject({ verdict: 'unknown', shortfallBtuh: null, installedComplete: false })
    const doc = house([thing('r', 'tech.heater', 2000, 1500, { watts: 1500 })])
    expect(placedEquipment(doc, registry, cold)[0]).toMatchObject({ roomId: 'a', capacitySource: 'estimate from electrical watts (resistive heat)' })
    expect(placedEquipment(doc, registry, cold)[0].capacityBtuh).toBeCloseTo(5118, 6)
    expect(a(doc).heating.verdict).toBe('meets')
  })

  it('takes a server from the drawing into the cooling gain', () => {
    const doc = house([thing('s', 'tech.server', 2000, 1500, { watts: 300 })])
    expect(a(doc, createScenario('s', { outdoor: { tempC: 30 } })).coolingGain.components.servers).toBe(300)
  })

  it('flags an open exterior door as left out', () => {
    const r = a(house(), updateScenario(cold, { openings: { door: 'open' } }))
    expect(r.heatingLoss.complete).toBe(false)
    expect(r.heatingLoss.excluded).toEqual(['airflow through open opening door'])
  })

  it('leaves a room whose walls do not close without figures', () => {
    const doc = applyOps(createDocument(), [wall('w', 0, 0, 3000, 0), room('a', 1000, 1000)])
    const result = estimate(doc, registry, cold)
    expect(result.rooms[0]).toMatchObject({ enclosed: false, floorAreaM2: null, volumeM3: null })
    expect(result.totals.heatingLoss.watts).toBeNull()
  })

  it('knows when a result is stale', () => {
    const doc = house()
    const result = estimate(doc, registry, cold)
    expect(isStale(result, doc, registry, cold)).toBe(false)
    expect(isStale(result, house([thing('c', 'arch.chair', 2000, 1500)]), registry, cold)).toBe(false)
    expect(isStale(result, applyOps(doc, [{ op: 'update_node', id: 'win', patch: { x: 1100 } }]), registry, cold)).toBe(true)
    expect(isStale(result, doc, registry, updateScenario(cold, { infiltrationAch: 1 }))).toBe(true)
    expect(estimate(doc, registry, cold)).toEqual(result)
  })

  it('compares two scenarios', () => {
    const good = updateScenario(createScenario('good', { outdoor: { tempC: -5 } }), { envelope: { preset: 'good' } })
    const c = compareEstimates(estimate(house(), registry, cold), estimate(house(), registry, good))
    expect(c.totals.heatingBtuh.delta).toBeLessThan(0)
    expect(c.inputs.map((i) => i.key)).toContain('envelope.wallU')
  })
})

describe('scenario', () => {
  it('is immutable, keeps unknown properties and rejects bad values', () => {
    expect(Object.isFrozen(cold.outdoor)).toBe(true)
    const next = updateScenario(cold, { outdoor: { tempC: null } })
    expect(next.outdoor).toEqual({})
    expect(cold.outdoor?.tempC).toBe(-5)
    expect(parseScenario({ ...cold, custom: 1 })).toMatchObject({ custom: 1 })
    expect(() => createScenario('x', { infiltrationAch: -1 })).toThrow(ScenarioError)
    expect(() => createScenario('x', { outdoor: { tempC: Number.NaN } })).toThrow(ScenarioError)
    expect(() => parseScenario('{')).toThrow(ScenarioError)
  })
})

describe('review regressions', () => {
  const at = (doc: Document, id: string, scenario = cold) => estimate(doc, registry, scenario).rooms.find((r) => r.roomId === id)!
  const hot = createScenario('summer', { outdoor: { tempC: 34 } })

  it('counts an electric radiator as heating of unstated capacity, not as no heating', () => {
    const doc = house([thing('er', 'elec.radiator', 1500, 2980, { length: 1000 })])
    expect(at(doc, 'a').equipmentIds).toEqual(['er'])
    expect(at(doc, 'a').heating).toMatchObject({ verdict: 'unknown', installedComplete: false })
  })

  it('does not give the whole central unit to the room it stands in', () => {
    const doc = house([thing('ahu', 'tech.airhandler', 2000, 1500, { capacityBtuh: 60000 })])
    expect(at(doc, 'a').heating).toMatchObject({ verdict: 'unknown', installedBtuh: 0, shortfallBtuh: null })
    expect(at(doc, 'b').heating.verdict).toBe('unknown')
    expect(estimate(doc, registry, cold).totals.heating.installedBtuh).toBe(60000)
  })

  it('leaves a unit that stands in no room out of the building capacity, and says so', () => {
    const result = estimate(house([thing('far', 'tech.windowac', 20000, 20000, { capacityBtuh: 90000 })]), registry, hot)
    expect(result.totals.cooling.installedBtuh).toBe(0)
    expect(result.warnings.join()).toContain('far')
  })

  it('takes a wall opening as a hole, not as a door', () => {
    const r = at(house([thing('hole', 'arch.wallopening', 1000, 3200, { width: 1000, height: 1000 })]), 'a')
    expect(r.exteriorDoorAreaM2).toBeCloseTo(1.836, 4)
    expect(r.exteriorWallAreaM2).toBeCloseTo(11 * 2.4 - 1.5 - 1.836 - 1, 2)
    expect(r.heatingLoss.excluded).toEqual(['airflow through open opening hole'])
  })

  it('does not class a partition stub inside a room as exterior wall', () => {
    const r = at(house([wall('stub', 2100, 3200, 2100, 1800)]), 'a')
    // The stub's end cap and sides are inside the room; the outside wall behind it is 200 mm narrower.
    expect(r.exteriorWallLengthM).toBeCloseTo(10.8, 1)
  })

  it('counts the walls round a courtyard inside a room', () => {
    const box = (id: string, x0: number, y0: number, x1: number, y1: number): Op[] => [wall(`${id}t`, x0, y0, x1, y0), wall(`${id}r`, x1, y0, x1, y1), wall(`${id}b`, x1, y1, x0, y1), wall(`${id}l`, x0, y1, x0, y0)]
    const doc = applyOps(createDocument(), [...box('o', 0, 0, 10000, 10000), ...box('i', 4000, 4000, 6000, 6000), room('a', 1000, 1000), { op: 'add_node', node: { type: 'room', id: 'yard', parent: 'page_1', x: 5000, y: 5000, open: true } }])
    // 4 × 9.8 m outside and 4 × 2.2 m round the yard.
    expect(at(doc, 'a').exteriorWallLengthM).toBeCloseTo(48, 1)
  })

  it('finds the walls of a room that is in a group', () => {
    const doc = applyOps(house(), [{ op: 'add_node', node: { type: 'group', id: 'g', parent: 'page_1' } }, { op: 'update_node', id: 'a', patch: { parent: 'g' } }])
    expect(at(doc, 'a').exteriorWallLengthM).toBeCloseTo(11, 2)
  })

  it('keeps the ceiling under the area of the walls, floor openings or not', () => {
    const doc = house([{ op: 'add_node', node: { type: 'slab', id: 'void', parent: 'page_1', hole: true, points: [{ x: 500, y: 500 }, { x: 1500, y: 500 }, { x: 1500, y: 1500 }, { x: 500, y: 1500 }] } }])
    expect(at(doc, 'a').heatingLoss.components.ceiling).toBeCloseTo(0.35 * 12 * 25, 2)
  })

  it('does not present a heater estimate or a partial server sum as read from the drawing', () => {
    const doc = house([thing('h', 'tech.heater', 2000, 1500, { watts: 1500 }), thing('s1', 'tech.server', 1000, 2000, { watts: 300 }), thing('s2', 'tech.server', 3000, 2000)])
    const inputs = wizardInputs(doc, registry, cold)
    expect(inputs.find((i) => i.key === 'equipment.h.capacityBtuh')).toMatchObject({ status: 'default', basis: 'default' })
    expect(inputs.find((i) => i.key === 'loads.a.serverW')).toMatchObject({ status: 'default', basis: 'default', value: 500 })
  })

  it('counts drawn equipment as the airflow preview does, an assumed server included, and says what is not given', () => {
    const doc = house([thing('s1', 'tech.server', 1000, 2000, { watts: 300 }), thing('s2', 'tech.server', 3000, 2000), thing('sw', 'tech.switch', 2000, 2000, { watts: 45 })])
    const r = a(doc)
    expect(r.coolingGain.components).toMatchObject({ servers: 500, drawn: 45, equipment: null, people: null })
    expect(r.drawnW).toEqual({ servers: 500, assumedServers: 1, other: 45 })
    expect(r.missingLoads).toEqual(['people', 'equipment', 'lighting'])
    expect(r.warnings.join()).toContain('200 W each is assumed')
    expect(a(doc, updateScenario(cold, { loads: { a: { serverW: 900 } } })).coolingGain.components.servers).toBe(900)
  })

  it('sets each unit against the rooms it serves', () => {
    const doc = house([thing('ac', 'tech.windowac', 6000, 0, { capacityBtuh: 8000 })])
    const result = estimate(doc, registry, createScenario('hot', { outdoor: { tempC: 35 } }))
    expect(result.service).toHaveLength(1)
    expect(result.service[0]).toMatchObject({ unitIds: ['ac'], roomIds: ['b'], heating: null, cooling: { installedBtuh: 8000 } })
    expect(result.service[0].cooling!.requiredBtuh).toBeCloseTo(result.rooms.find((r) => r.roomId === 'b')!.coolingGain.btuh!, 3)
  })

  it('offers the envelope preset, and asks of each key once over several plans', () => {
    const doc = applyOps(house(), [{ op: 'add_node', node: { type: 'page', id: 'page_2', parent: null } }, { op: 'add_node', node: { type: 'room', id: 'z', parent: 'page_2', x: 0, y: 0 } }])
    const keys = wizardInputs(doc, registry, cold).map((i) => i.key)
    expect(keys).toContain('envelope.preset')
    expect(keys.filter((k) => k === 'envelope.ceilingExposed')).toHaveLength(1)
    expect(estimate(doc, registry, cold).warnings.join()).toContain('more than one page')
  })

  it('says when the scenario names things the drawing does not have', () => {
    const scenario = updateScenario(cold, { planId: 'nope', loads: { kitchen: { people: 1 } } })
    const text = estimate(house(), registry, scenario).warnings.join()
    expect(text).toContain('nope')
    expect(text).toContain('kitchen')
  })

  it('gives no total floor area when no room could be measured', () => {
    const doc = applyOps(createDocument(), [wall('w', 0, 0, 3000, 0), room('a', 1000, 1000)])
    expect(estimate(doc, registry, cold).totals.floorAreaM2).toBeNull()
  })

  it('treats a level with no enclosed space over it as no cover', () => {
    const doc = applyOps(createDocument(), [
      { op: 'add_node', node: { type: 'level', id: 'l1', parent: 'page_1', height: 2500 } },
      { op: 'add_node', node: { type: 'level', id: 'l2', parent: 'page_1', height: 2500 } },
      ...house().nodes && (['top', 'right', 'bottom', 'left', 'mid', 'a'] as const).map((id): Op => {
        const { order: _, ...node } = house().nodes[id] as unknown as Record<string, unknown>
        return { op: 'add_node', node: { ...node, parent: 'l1' } as never }
      }),
    ])
    expect(at(doc, 'a').heatingLoss.components.ceiling).toBeGreaterThan(0)
  })

  it('does not say placed capacity covers a load of nothing', () => {
    expect(at(house(), 'a', updateScenario(cold, { outdoor: { tempC: 25 } })).heating.note).toBe('no heating load at this outdoor temperature')
  })
})
