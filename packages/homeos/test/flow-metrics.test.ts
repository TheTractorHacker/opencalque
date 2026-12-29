import { describe, expect, it } from 'vitest'
import { compareFlowMetrics, compareMeasured, flowDifference, flowMetrics, roomSpreadC } from '../src/flow-metrics'
import type { FlowField, FlowSetup, FlowThresholds } from '../src/flow-types'

const TH: FlowThresholds = { stagnantMs: 0.05, draughtMs: 0.2, occupiedMm: 1800 }

/** 4 x 1 x 2 cells of 1 m; the lower layer at 20 °C and still, the upper at 24 °C and moving. */
function field(): FlowField {
  const out: FlowField = { nx: 4, ny: 1, nz: 2, cellMm: 1000, originMm: { x: 0, y: 0, z: 0 }, solid: new Uint8Array(8), velocity: new Float32Array(24), temperature: new Float32Array(8), timeS: 0 }
  for (let c = 0; c < 8; c++) {
    out.temperature[c] = c < 4 ? 20 : 24
    out.velocity[3 * c] = c < 4 ? 0.01 : 0.5
  }
  out.temperature[3] = 30
  return out
}
const rect = (a: number, b: number) => [{ x: a, y: 0 }, { x: b, y: 0 }, { x: b, y: 1000 }, { x: a, y: 1000 }]
const setup: FlowSetup = {
  outline: rect(0, 4000), holes: [], heightMm: 2000, cellMm: 1000, fans: [], initialTemperatureC: 20,
  openings: [{ id: 's', name: 's', kind: 'supply', centreMm: { x: 0, y: 500, z: 1500 }, widthMm: 500, heightMm: 500, normal: { x: 1, y: 0, z: 0 }, flowM3s: 0.1, temperatureC: 14, sensibleW: -700 }],
  heat: [{ id: 'h', name: 'h', centreMm: { x: 3500, y: 500, z: 250 }, sizeMm: { x: 500, y: 500, z: 500 }, watts: 400 }],
  rooms: [{ id: 'a', name: 'A', outline: rect(0, 2000), holes: [] }, { id: 'b', name: 'B', outline: rect(2000, 4000), holes: [] }, { id: 'none', name: 'N', outline: rect(9000, 9500), holes: [] }],
}

describe('flow metrics', () => {
  it('takes figures of the whole and of each room with air', () => {
    const [all, a, b, ...rest] = flowMetrics(field(), setup, TH)
    expect(rest).toEqual([])
    expect(all).toMatchObject({ roomId: null, minC: 20, maxC: 30, stagnantPct: 50, draughtPct: 50, meanAgeS: null, supplyOutputW: -700, surfaceW: null, heatSourcesW: 400 })
    expect(a).toMatchObject({ roomId: 'a', meanC: 22, floorCeilingDeltaC: 4, heatSourcesW: 0, supplyOutputW: -700 })
    expect(a.meanSpeedMs).toBeCloseTo(0.255, 6)
    expect(b).toMatchObject({ roomId: 'b', meanC: 24.5, floorCeilingDeltaC: -1, heatSourcesW: 400, supplyOutputW: null })
    expect(roomSpreadC([all, a, b])).toBeCloseTo(2.5, 6)
    expect(roomSpreadC([all])).toBeNull()
  })

  it('compares two results, leaving what is not there as null', () => {
    const b = field()
    b.temperature = b.temperature.map((t) => t + 1)
    const change = compareFlowMetrics(flowMetrics(field(), setup, TH), flowMetrics(b, setup, TH))
    expect(change[0].delta.meanC).toBeCloseTo(1, 6)
    expect(change[0].delta.meanAgeS).toBeNull()
    b.solid[0] = 1
    const diff = flowDifference(field(), b)!
    expect(diff.temperature[1]).toBeCloseTo(1, 6)
    expect(diff.temperature[0]).toBeNaN()
    expect(flowDifference(field(), { ...b, cellMm: 500 })).toBeNull()
  })

  it('sets sensors beside the field', () => {
    const at = (x: number) => ({ id: `s${x}`, name: 's', positionMm: { x, y: 500, z: 500 }, measuredC: 21, at: 0 })
    const out = compareMeasured(field(), [at(500), at(99999)])
    expect(out.rows.map((r) => r.simulatedC)).toEqual([expect.closeTo(20, 3), null])
    expect(out.metrics).toMatchObject({ n: 1 })
    expect(compareMeasured(field(), []).metrics).toBeNull()
  })
})
