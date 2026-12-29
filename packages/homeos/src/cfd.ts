/**
 * Airflow prototype for ONE rectangular room: steady, incompressible, Boussinesq buoyancy, k-epsilon,
 * solved by OpenFOAM's buoyantBoussinesqSimpleFoam. This module is pure (no Node, no DOM): it checks
 * the input, writes the text of an OpenFOAM case, reads back its logs and fields, judges whether the
 * run can be believed and draws a slice as SVG. `node/openfoam-run.ts` runs the solver.
 *
 * Coordinates given and returned are those of the plan: millimetres, x from the room's left face to
 * the right, y from its top face downwards (as drawn), z from the floor up. "top", "bottom", "left"
 * and "right" are the walls as the plan shows them. Inside the case they are metres with y flipped, so
 * that the axes are right-handed.
 *
 * Every result is an estimate. It has not been validated against measurements.
 */
import { roomAt, type Document, type Vec2 } from '@opencalque/core'

export const CFD_SOLVER = 'buoyantBoussinesqSimpleFoam'

export type CfdWall = 'left' | 'right' | 'top' | 'bottom'
export type CfdSurface = CfdWall | 'floor' | 'ceiling'
export const CFD_SURFACES: readonly CfdSurface[] = ['left', 'right', 'top', 'bottom', 'floor', 'ceiling']

/** A rectangular opening on a wall. `offsetMm` runs from the wall's left end (top and bottom walls) or its top end (left and right walls). */
export interface CfdOpening {
  wall: CfdWall
  offsetMm: number
  widthMm: number
  /** Its lower edge over the floor. */
  bottomMm: number
  heightMm: number
}

export type CfdAirflowUnit = 'cfm' | 'L/s' | 'm3/h' | 'm3/s'
const TO_M3S: Record<CfdAirflowUnit, number> = { cfm: 0.00047194745, 'L/s': 0.001, 'm3/h': 1 / 3600, 'm3/s': 1 }

export interface CfdInlet extends CfdOpening {
  /** Volume flow the unit supplies, from its data sheet or a measurement. Never derived from a cooling capacity. */
  airflow: { value: number; unit: CfdAirflowUnit }
  temperatureC: number
  /** Angle the jet leaves below the horizontal, 0 to 75 degrees. 0, horizontal, when left out (stated as an assumption). */
  downAngleDeg?: number
}

/** `watts` is the total heat into the air through the surface; negative takes heat out. */
export type CfdHeat = { kind: 'adiabatic' } | { kind: 'temperature'; celsius: number } | { kind: 'heat'; watts: number }

export interface CfdRoomInput {
  /** The scenario's name, written on every result. */
  name: string
  widthMm: number
  depthMm: number
  heightMm: number
  inlet: CfdInlet
  outlet: CfdOpening
  /** All six surfaces, each said: none is assumed. */
  heat: Record<CfdSurface, CfdHeat>
  /** Target cell size, 50 to 500 mm. 150 when left out. */
  cellSizeMm?: number
  /** Most SIMPLE iterations, 10 to 20000. 3000 when left out. */
  maxIterations?: number
}

export class CfdInputError extends Error {
  constructor(readonly errors: string[]) {
    super(`CFD input refused: ${errors.join('; ')}`)
    this.name = 'CfdInputError'
  }
}

// ---------------------------------------------------------------- the room of a drawing

export type CfdRoomShape = { ok: true; widthMm: number; depthMm: number; originMm: Vec2 } | { ok: false; error: string }

/** Takes out the corners of an outline at which it goes straight on (where a wall is split, a door). */
function corners(outline: Vec2[]): Vec2[] {
  const ring = outline.filter((p, i) => {
    const q = outline[(i + outline.length - 1) % outline.length]
    return Math.hypot(p.x - q.x, p.y - q.y) > 1
  })
  return ring.filter((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length]
    const b = ring[(i + 1) % ring.length]
    const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)
    return Math.abs(cross) / Math.max(1e-9, Math.hypot(b.x - a.x, b.y - a.y)) > 1
  })
}

/**
 * The inside width and depth of the room at `point` on the plan `planId`, refused unless it is a
 * rectangle square to the page with nothing cut out of it. The height is not read from the drawing:
 * the caller gives it.
 */
export function rectangularRoomFromDocument(doc: Document, planId: string, point: Vec2): CfdRoomShape {
  const region = roomAt(doc, planId, point)
  if (!region) return { ok: false, error: 'No closed room at this point' }
  if (region.holes.length) return { ok: false, error: 'The room has something standing in it that is cut out of its floor (a column, an inner room): only an empty rectangle is supported' }
  const ring = corners(region.outline)
  if (ring.length !== 4) return { ok: false, error: `The room is not rectangular (${ring.length} corners)` }
  const xs = ring.map((p) => p.x)
  const ys = ring.map((p) => p.y)
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const aligned = ring.every((p) => (Math.abs(p.x - x0) <= 5 || Math.abs(p.x - x1) <= 5) && (Math.abs(p.y - y0) <= 5 || Math.abs(p.y - y1) <= 5))
  if (!aligned) return { ok: false, error: 'The room is not a rectangle square to the page (skewed or rotated rooms are not supported)' }
  const tenth = (v: number) => Math.round(v * 10) / 10
  return { ok: true, widthMm: tenth(x1 - x0), depthMm: tenth(y1 - y0), originMm: { x: x0, y: y0 } }
}

// ---------------------------------------------------------------- input

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Every reason the input cannot be run, none when it can. Takes anything, so that a file or a form can be checked. */
export function validateCfdRoom(input: unknown): string[] {
  if (!isObject(input)) return ['No input']
  const errors: string[] = []
  const num = (v: unknown, what: string, min: number, max: number): v is number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`${what} is missing or not a number`)
    else if (v < min || v > max) errors.push(`${what} must be from ${min} to ${max}, not ${v}`)
    else return true
    return false
  }
  if (typeof input.name !== 'string' || !input.name.trim()) errors.push('Scenario name is missing')
  const w = num(input.widthMm, 'Room width (mm)', 1000, 20000)
  const d = num(input.depthMm, 'Room depth (mm)', 1000, 20000)
  const h = num(input.heightMm, 'Room height (mm)', 1800, 8000)
  const openings: { o: CfdOpening; what: string }[] = []
  for (const [key, what] of [['inlet', 'Inlet'], ['outlet', 'Outlet']] as const) {
    const o = input[key]
    if (!isObject(o)) {
      errors.push(`${what} is missing`)
      continue
    }
    const wall = o.wall
    if (wall !== 'left' && wall !== 'right' && wall !== 'top' && wall !== 'bottom') {
      errors.push(`${what} wall must be left, right, top or bottom`)
      continue
    }
    const sizes = [num(o.offsetMm, `${what} offset (mm)`, 0, 20000), num(o.widthMm, `${what} width (mm)`, 50, 20000), num(o.bottomMm, `${what} bottom (mm)`, 0, 8000), num(o.heightMm, `${what} height (mm)`, 30, 8000)]
    if (!sizes.every(Boolean) || !w || !d || !h) continue
    const opening = o as unknown as CfdOpening
    const length = wall === 'left' || wall === 'right' ? (input.depthMm as number) : (input.widthMm as number)
    if (opening.offsetMm + opening.widthMm > length + 0.01) errors.push(`${what} runs past the end of its wall`)
    else if (opening.bottomMm + opening.heightMm > (input.heightMm as number) + 0.01) errors.push(`${what} runs above the ceiling`)
    else openings.push({ o: opening, what })
  }
  if (openings.length === 2) {
    const [a, b] = [openings[0].o, openings[1].o]
    if (a.wall === b.wall && a.offsetMm < b.offsetMm + b.widthMm && b.offsetMm < a.offsetMm + a.widthMm && a.bottomMm < b.bottomMm + b.heightMm && b.bottomMm < a.bottomMm + a.heightMm)
      errors.push('Inlet and outlet overlap')
  }
  if (isObject(input.inlet)) {
    const flow = input.inlet.airflow
    if (!isObject(flow)) errors.push('Inlet airflow is missing: give the unit\'s airflow (cfm, L/s, m3/h or m3/s). It is never derived from BTU/h')
    else {
      if (typeof flow.unit !== 'string' || !Object.hasOwn(TO_M3S, flow.unit)) errors.push('Inlet airflow unit must be cfm, L/s, m3/h or m3/s (BTU/h is a capacity, not an airflow)')
      else if (num(flow.value, 'Inlet airflow', 0, 1e6)) {
        const q = flow.value * TO_M3S[flow.unit as CfdAirflowUnit]
        if (!(q > 0 && q <= 5)) errors.push('Inlet airflow must be above 0 and at most 5 m3/s')
      }
    }
    num(input.inlet.temperatureC, 'Supply air temperature (C)', -20, 70)
    if (input.inlet.downAngleDeg !== undefined) num(input.inlet.downAngleDeg, 'Inlet down angle (degrees)', 0, 75)
  }
  if (!isObject(input.heat)) errors.push('Heat boundaries are missing: say each of left, right, top, bottom, floor and ceiling')
  else
    for (const surface of CFD_SURFACES) {
      const b = input.heat[surface]
      if (!isObject(b)) errors.push(`Heat boundary of ${surface} is missing (say adiabatic if none)`)
      else if (b.kind === 'temperature') num(b.celsius, `Temperature of ${surface} (C)`, -30, 90)
      else if (b.kind === 'heat') num(b.watts, `Heat of ${surface} (W)`, -20000, 20000)
      else if (b.kind !== 'adiabatic') errors.push(`Heat boundary of ${surface} must be adiabatic, temperature or heat`)
    }
  if (!errors.length) {
    // With no surface of a fixed temperature the air that leaves is known before anything is solved.
    const { inlet, heat } = input as unknown as CfdRoomInput
    const surfaces = CFD_SURFACES.map((s) => heat[s])
    if (surfaces.every((b) => b.kind !== 'temperature')) {
      const watts = surfaces.reduce((sum, b) => sum + (b.kind === 'heat' ? b.watts : 0), 0)
      const leaving = inlet.temperatureC + watts / (AIR.rho * AIR.cp * inlet.airflow.value * TO_M3S[inlet.airflow.unit])
      if (leaving < -30 || leaving > 90) errors.push(`With ${watts} W and this airflow the air would leave at ${leaving.toFixed(0)} C, outside -30 to 90: check the heat and the airflow`)
    }
  }
  if (input.cellSizeMm !== undefined) num(input.cellSizeMm, 'Cell size (mm)', 50, 500)
  if (input.maxIterations !== undefined) num(input.maxIterations, 'Most iterations', 10, 20000)
  return errors
}

// ---------------------------------------------------------------- the case

export interface CfdMesh {
  cells: number
  cellSizeMm: number
  /** Cell edges, in metres, in the case's own axes (y up the plan). */
  x: number[]
  y: number[]
  z: number[]
  /** Faces on the inlet and on the outlet. */
  inletFaces: number
  outletFaces: number
}

export interface CfdCase {
  input: CfdRoomInput
  /** Path in the case folder to text. */
  files: Record<string, string>
  mesh: CfdMesh
  flowM3s: number
  /** Speed of the supply jet, along its discharge angle. */
  inletSpeedMs: number
  referenceTemperatureC: number
  /** Total heat put in by the 'heat' surfaces, in W. */
  heatW: number
  /** True when no surface has a fixed temperature, so that the heat balance can be checked exactly. */
  energyCheckable: boolean
  assumptions: string[]
}

const AIR = { rho: 1.2, cp: 1005, nu: 1.5e-5, beta: 3.4e-3, pr: 0.71, prt: 0.85 }
const MAX_CELLS = 400_000
const INTENSITY = 0.05

type Box = [number, number, number, number, number, number] // x0 x1 y0 y1 z0 z1, metres

/** The opening as a box of no thickness on its wall, in the case's axes. */
function openingBox(o: CfdOpening, W: number, D: number): Box {
  const [a, b] = [o.offsetMm / 1000, (o.offsetMm + o.widthMm) / 1000]
  const [z0, z1] = [o.bottomMm / 1000, (o.bottomMm + o.heightMm) / 1000]
  if (o.wall === 'left') return [0, 0, D - b, D - a, z0, z1]
  if (o.wall === 'right') return [W, W, D - b, D - a, z0, z1]
  if (o.wall === 'top') return [a, b, D, D, z0, z1]
  return [a, b, 0, 0, z0, z1]
}

/** Cell edges along one axis: through every opening edge exactly, at least two cells across each part. */
function edges(length: number, cuts: number[], cell: number, axis: string): number[] {
  const points = [0, length]
  for (const c of cuts) if (points.every((p) => Math.abs(p - c) > 1e-4)) points.push(c)
  points.sort((a, b) => a - b)
  const out = [0]
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]]
    if (b - a < 0.0199) throw new CfdInputError([`Opening edges are ${Math.round((b - a) * 1000)} mm from another edge along ${axis}: make them meet or leave at least 20 mm`])
    const n = Math.max(2, Math.round((b - a) / cell))
    for (let k = 1; k <= n; k++) out.push(k === n ? b : a + ((b - a) * k) / n)
  }
  return out
}

const fmt = (v: number) => String(Number(v.toPrecision(10)))
const vec = (v: number[]) => `(${v.map(fmt).join(' ')})`

function header(cls: string, object: string, location?: string): string {
  return `FoamFile\n{\n    version 2.0;\n    format ascii;\n    class ${cls};\n${location ? `    location "${location}";\n` : ''}    object ${object};\n}\n`
}
const dict = (object: string, body: string) => `${header('dictionary', object)}\n${body}\n`

type Patch = 'inlet' | 'outlet' | 'wallLeft' | 'wallRight' | 'wallTop' | 'wallBottom' | 'floor' | 'ceiling'
const PATCH_OF: Record<CfdSurface, Patch> = { left: 'wallLeft', right: 'wallRight', top: 'wallTop', bottom: 'wallBottom', floor: 'floor', ceiling: 'ceiling' }
const PATCHES: Patch[] = ['inlet', 'outlet', ...CFD_SURFACES.map((s) => PATCH_OF[s])]

/**
 * One block per cell of the grid of edges, so that openings lie exactly on faces and the cells of
 * the mesh are numbered as the blocks are written: x fastest, then y, then z.
 */
function blockMeshDict(x: number[], y: number[], z: number[], inlet: Box, outlet: Box): { text: string; inletFaces: number; outletFaces: number } {
  const [nx, ny, nz] = [x.length - 1, y.length - 1, z.length - 1]
  const id = (i: number, j: number, k: number) => i + (nx + 1) * (j + (ny + 1) * k)
  const vertices: string[] = []
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) vertices.push(vec([x[i], y[j], z[k]]))
  const blocks: string[] = []
  const faces = Object.fromEntries(PATCHES.map((p) => [p, [] as string[]])) as Record<Patch, string[]>
  const within = (b: Box, p: [number, number, number]) => p.every((v, axis) => v >= b[axis * 2] - 1e-6 && v <= b[axis * 2 + 1] + 1e-6)
  const put = (wall: Patch, corners: number[], centre: [number, number, number]) => {
    const patch = within(inlet, centre) ? 'inlet' : within(outlet, centre) ? 'outlet' : wall
    faces[patch].push(`(${corners.join(' ')})`)
  }
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const v = [id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k), id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j + 1, k + 1), id(i, j + 1, k + 1)]
        blocks.push(`hex (${v.join(' ')}) (1 1 1) simpleGrading (1 1 1)`)
        const [cx, cy, cz] = [(x[i] + x[i + 1]) / 2, (y[j] + y[j + 1]) / 2, (z[k] + z[k + 1]) / 2]
        const [a, b, c, d, e, f, g, h] = v
        if (i === 0) put('wallLeft', [a, e, h, d], [x[0], cy, cz])
        if (i === nx - 1) put('wallRight', [b, c, g, f], [x[nx], cy, cz])
        if (j === 0) put('wallBottom', [a, b, f, e], [cx, y[0], cz])
        if (j === ny - 1) put('wallTop', [d, h, g, c], [cx, y[ny], cz])
        if (k === 0) put('floor', [a, d, c, b], [cx, cy, z[0]])
        if (k === nz - 1) put('ceiling', [e, f, g, h], [cx, cy, z[nz]])
      }
  const boundary = PATCHES.map((p) => `    ${p}\n    {\n        type ${p === 'inlet' || p === 'outlet' ? 'patch' : 'wall'};\n        faces\n        (\n            ${faces[p].join('\n            ')}\n        );\n    }`)
  const text = dict('blockMeshDict', `scale 1;\n\nvertices\n(\n${vertices.join('\n')}\n);\n\nblocks\n(\n${blocks.join('\n')}\n);\n\nedges ();\n\nboundary\n(\n${boundary.join('\n')}\n);\n\nmergePatchPairs ();`)
  return { text, inletFaces: faces.inlet.length, outletFaces: faces.outlet.length }
}

function field(cls: 'volScalarField' | 'volVectorField', name: string, dimensions: string, internal: string, patch: (p: Patch) => string): string {
  return `${header(cls, name, '0')}\ndimensions ${dimensions};\n\ninternalField uniform ${internal};\n\nboundaryField\n{\n${PATCHES.map((p) => `    ${p} { ${patch(p)} }`).join('\n')}\n}\n`
}

const surfaceOf = (patch: Patch) => CFD_SURFACES.find((s) => PATCH_OF[s] === patch)

/** Writes the OpenFOAM case of a room. Throws `CfdInputError` for input it refuses. */
export function buildOpenFoamCase(input: CfdRoomInput): CfdCase {
  const errors = validateCfdRoom(input)
  if (errors.length) throw new CfdInputError(errors)
  const cell = (input.cellSizeMm ?? 150) / 1000
  const maxIterations = Math.round(input.maxIterations ?? 3000)
  const [W, D, H] = [input.widthMm / 1000, input.depthMm / 1000, input.heightMm / 1000]
  const inletBox = openingBox(input.inlet, W, D)
  const outletBox = openingBox(input.outlet, W, D)
  // Refused before the edges are made: a room of 20 m in cells of 50 mm is millions of cells.
  if ((W / cell) * (D / cell) * (H / cell) > MAX_CELLS) throw new CfdInputError([`More than ${MAX_CELLS} cells: use a larger cell size`])
  const x = edges(W, [inletBox[0], inletBox[1], outletBox[0], outletBox[1]], cell, 'x')
  const y = edges(D, [inletBox[2], inletBox[3], outletBox[2], outletBox[3]], cell, 'y')
  const z = edges(H, [inletBox[4], inletBox[5], outletBox[4], outletBox[5]], cell, 'z')
  const cells = (x.length - 1) * (y.length - 1) * (z.length - 1)
  if (cells > MAX_CELLS) throw new CfdInputError([`${cells} cells, more than ${MAX_CELLS}: use a larger cell size`])

  const flowM3s = input.inlet.airflow.value * TO_M3S[input.inlet.airflow.unit]
  const [ow, oh] = [input.inlet.widthMm / 1000, input.inlet.heightMm / 1000]
  // Through the face of the opening; a jet turned down keeps that flow, so it is faster along its own line.
  const through = flowM3s / (ow * oh)
  const angle = ((input.inlet.downAngleDeg ?? 0) * Math.PI) / 180
  const speed = through / Math.cos(angle)
  if (speed > 20) throw new CfdInputError([`Supply speed would be ${speed.toFixed(1)} m/s (over 20): check the airflow, the inlet size and the down angle`])
  const down = through * Math.tan(angle)
  // Into the room, from the wall it is on.
  const normal = { left: [1, 0], right: [-1, 0], top: [0, -1], bottom: [0, 1] }[input.inlet.wall]
  const u = [normal[0] * through, normal[1] * through, -down]
  const supplyK = input.inlet.temperatureC + 273.15
  const fixed = CFD_SURFACES.flatMap((s) => (input.heat[s].kind === 'temperature' ? [(input.heat[s] as { celsius: number }).celsius] : []))
  const sources = CFD_SURFACES.flatMap((s) => {
    const b = input.heat[s]
    return b.kind === 'heat' && b.watts !== 0 ? [{ surface: s, watts: b.watts }] : []
  })
  const heatW = sources.reduce((sum, s) => sum + s.watts, 0)
  // Buoyancy is taken about the temperature the room should settle near.
  const referenceC = fixed.length ? (input.inlet.temperatureC + fixed.reduce((a, b) => a + b, 0) / fixed.length) / 2 : input.inlet.temperatureC + heatW / (AIR.rho * AIR.cp * flowM3s) / 2
  const refK = referenceC + 273.15
  const k = 1.5 * (speed * INTENSITY) ** 2
  const lengthScale = 0.07 * ((2 * ow * oh) / (ow + oh))
  const eps = (0.09 ** 0.75 * k ** 1.5) / lengthScale

  const files: Record<string, string> = {}
  const block = blockMeshDict(x, y, z, inletBox, outletBox)
  files['system/blockMeshDict'] = block.text

  files['0/U'] = field('volVectorField', 'U', '[0 1 -1 0 0 0 0]', '(0 0 0)', (p) =>
    p === 'inlet' ? `type fixedValue; value uniform ${vec(u)};` : p === 'outlet' ? 'type pressureInletOutletVelocity; value uniform (0 0 0);' : 'type noSlip;',
  )
  files['0/T'] = field('volScalarField', 'T', '[0 0 0 1 0 0 0]', fmt(refK), (p) => {
    if (p === 'inlet') return `type fixedValue; value uniform ${fmt(supplyK)};`
    if (p === 'outlet') return `type inletOutlet; inletValue uniform ${fmt(refK)}; value uniform ${fmt(refK)};`
    const b = input.heat[surfaceOf(p)!]
    return b.kind === 'temperature' ? `type fixedValue; value uniform ${fmt(b.celsius + 273.15)};` : 'type zeroGradient;'
  })
  files['0/p_rgh'] = field('volScalarField', 'p_rgh', '[0 2 -2 0 0 0 0]', '0', (p) => (p === 'outlet' ? 'type fixedValue; value uniform 0;' : 'type fixedFluxPressure; rho rhok; value uniform 0;'))
  for (const [name, value, dims, wallFunction] of [
    ['k', k, '[0 2 -2 0 0 0 0]', 'kqRWallFunction'],
    ['epsilon', eps, '[0 2 -3 0 0 0 0]', 'epsilonWallFunction'],
  ] as const)
    files[`0/${name}`] = field('volScalarField', name, dims, fmt(value), (p) =>
      p === 'inlet' ? `type fixedValue; value uniform ${fmt(value)};` : p === 'outlet' ? `type inletOutlet; inletValue uniform ${fmt(value)}; value uniform ${fmt(value)};` : `type ${wallFunction}; value uniform ${fmt(value)};`,
    )
  files['0/nut'] = field('volScalarField', 'nut', '[0 2 -1 0 0 0 0]', '0', (p) => (p === 'inlet' || p === 'outlet' ? 'type calculated; value uniform 0;' : 'type nutkWallFunction; value uniform 0;'))
  files['0/alphat'] = field('volScalarField', 'alphat', '[0 2 -1 0 0 0 0]', '0', (p) =>
    p === 'inlet' || p === 'outlet' ? 'type calculated; value uniform 0;' : `type alphatJayatillekeWallFunction; Prt ${AIR.prt}; value uniform 0;`,
  )

  files['constant/g'] = `${header('uniformDimensionedVectorField', 'g', 'constant')}\ndimensions [0 1 -2 0 0 0 0];\nvalue (0 0 -9.81);\n`
  files['constant/transportProperties'] = dict('transportProperties', `transportModel Newtonian;\nnu ${AIR.nu};\nbeta ${AIR.beta};\nTRef ${fmt(refK)};\nPr ${AIR.pr};\nPrt ${AIR.prt};`)
  files['constant/turbulenceProperties'] = dict('turbulenceProperties', 'simulationType RAS;\nRAS { RASModel kEpsilon; turbulence on; printCoeffs off; }')

  // No function objects: Ubuntu's 1912 package fails on any of them ("error in IOstream sha1"), so
  // the balances are worked out from the written fields instead.
  files['system/controlDict'] = dict(
    'controlDict',
    `application ${CFD_SOLVER};\nstartFrom startTime;\nstartTime 0;\nstopAt endTime;\nendTime ${maxIterations};\ndeltaT 1;\nwriteControl timeStep;\nwriteInterval ${maxIterations};\npurgeWrite 1;\nwriteFormat ascii;\nwritePrecision 8;\nwriteCompression off;\ntimeFormat general;\nrunTimeModifiable false;`,
  )
  // With nothing warmer or cooler than the supply, T is one value everywhere and its residual is noise.
  const thermal = sources.length > 0 || fixed.some((t) => Math.abs(t - input.inlet.temperatureC) > 1e-6)
  files['system/fvSchemes'] = dict(
    'fvSchemes',
    `ddtSchemes { default steadyState; }\ngradSchemes { default Gauss linear; }\ndivSchemes\n{\n    default none;\n    div(phi,U) bounded Gauss linearUpwind grad(U);\n    div(phi,T) bounded Gauss linearUpwind grad(T);\n    div(phi,k) bounded Gauss upwind;\n    div(phi,epsilon) bounded Gauss upwind;\n    div((nuEff*dev2(T(grad(U))))) Gauss linear;\n}\nlaplacianSchemes { default Gauss linear corrected; }\ninterpolationSchemes { default linear; }\nsnGradSchemes { default corrected; }`,
  )
  files['system/fvSolution'] = dict(
    'fvSolution',
    `solvers\n{\n    p_rgh { solver GAMG; smoother GaussSeidel; tolerance 1e-8; relTol 0.05; }\n    "(U|T|k|epsilon)" { solver PBiCGStab; preconditioner DILU; tolerance 1e-8; relTol 0.1; }\n}\nSIMPLE\n{\n    nNonOrthogonalCorrectors 0;\n    residualControl { p_rgh 1e-3; U 2e-4;${thermal ? ' T 2e-4;' : ''} "(k|epsilon)" 1e-3; }\n}\nrelaxationFactors\n{\n    fields { p_rgh 0.5; }\n    equations { U 0.4; T 0.7; "(k|epsilon)" 0.4; }\n}`,
  )

  if (sources.length) {
    // Each heated surface's watts go, as a source of that total, into the layer of cells against it.
    const layer: Record<CfdSurface, Box> = {
      left: [0, x[1], 0, D, 0, H],
      right: [x[x.length - 2], W, 0, D, 0, H],
      bottom: [0, W, 0, y[1], 0, H],
      top: [0, W, y[y.length - 2], D, 0, H],
      floor: [0, W, 0, D, 0, z[1]],
      ceiling: [0, W, 0, D, z[z.length - 2], H],
    }
    const actions = sources.map(({ surface }) => {
      const b = layer[surface]
      return `    { name heat_${surface}; type cellSet; action new; source boxToCell; sourceInfo { box ${vec([b[0] - 1e-6, b[2] - 1e-6, b[4] - 1e-6])} ${vec([b[1] + 1e-6, b[3] + 1e-6, b[5] + 1e-6])}; } }`
    })
    files['system/topoSetDict'] = dict('topoSetDict', `actions\n(\n${actions.join('\n')}\n);`)
    files['constant/fvOptions'] = dict(
      'fvOptions',
      sources
        .map(
          ({ surface, watts }) =>
            `heat_${surface}\n{\n    type scalarSemiImplicitSource;\n    active true;\n    scalarSemiImplicitSourceCoeffs\n    {\n        selectionMode cellSet;\n        cellSet heat_${surface};\n        volumeMode absolute;\n        injectionRateSuSp { T (${fmt(watts / (AIR.rho * AIR.cp))} 0); }\n    }\n}`,
        )
        .join('\n'),
    )
  }

  const assumptions = [
    'Estimate from a coarse steady-state simulation; not validated against measurements',
    'One empty rectangular room: no furniture, people, doors, windows or leakage other than what the heat boundaries say',
    `Air properties constant: density ${AIR.rho} kg/m3, specific heat ${AIR.cp} J/(kg K), kinematic viscosity ${AIR.nu} m2/s, expansion ${AIR.beta} 1/K; Boussinesq buoyancy; no radiation, no moisture`,
    'Turbulence: k-epsilon with wall functions, known to be rough for indoor jets and buoyant plumes',
    `Supply air uniform over the inlet rectangle (louvres and swirl not modelled), turbulence intensity ${INTENSITY * 100}%`,
    ...(input.inlet.downAngleDeg === undefined ? ['Supply jet horizontal (no discharge angle given)'] : []),
    'One supply and one extract of the same volume flow; the outlet is at constant pressure, and any air drawn back in through it is at the reference temperature',
    ...(sources.length ? ['A surface given in watts heats the layer of cells against it (total power exact, near-surface temperature approximate)'] : []),
  ]
  return {
    input,
    files,
    mesh: { cells, cellSizeMm: input.cellSizeMm ?? 150, x, y, z, inletFaces: block.inletFaces, outletFaces: block.outletFaces },
    flowM3s,
    inletSpeedMs: speed,
    referenceTemperatureC: referenceC,
    heatW,
    energyCheckable: fixed.length === 0,
    assumptions,
  }
}

// ---------------------------------------------------------------- reading what the solver wrote

/** The values of the cells in an ASCII field file: one number each, or three for a vector. Throws rather than fill any in. */
export function parseFoamField(text: string, cells: number): number[][] {
  // The first uniform value only, matched from where it starts: searched for as one pattern, a made-up file is slow.
  const start = /internalField\s+uniform\s+/.exec(text)
  const uniform = start ? /^(\([^)]*\)|[^;\s]+)\s*;/.exec(text.slice(start.index + start[0].length)) : null
  const tuple = (s: string) => {
    const values = s.trim().split(/\s+/).map((v) => (v ? Number(v) : NaN))
    if (values.some((v) => !Number.isFinite(v))) throw new Error(`Not a number in the field: ${s.slice(0, 40)}`)
    return values
  }
  if (uniform) {
    const value = tuple(uniform[1].replace(/[()]/g, ' '))
    return Array.from({ length: cells }, () => value)
  }
  const head = /internalField\s+nonuniform\s+List<(scalar|vector)>\s*(\d+)\s*\(/.exec(text)
  if (!head) throw new Error('No internalField in the field file')
  if (Number(head[2]) !== cells) throw new Error(`The field has ${head[2]} values, the mesh ${cells} cells`)
  const size = head[1] === 'vector' ? 3 : 1
  // The space before a value is passed on its own: in one pattern with it, a long run of spaces can be slow.
  const space = /\s*/y
  const item = size === 3 ? /\(([^()]*)\)/y : /([^\s()]+)/y
  item.lastIndex = head.index + head[0].length
  const values: number[][] = []
  let end = item.lastIndex
  while (values.length < cells) {
    space.lastIndex = item.lastIndex
    space.exec(text)
    item.lastIndex = space.lastIndex
    const found = item.exec(text)
    if (!found) throw new Error('The field file is cut short')
    const value = tuple(found[1])
    if (value.length !== size) throw new Error(`A value of the field has ${value.length} parts, not ${size}`)
    values.push(value)
    end = item.lastIndex
  }
  // The list's own closing bracket: without it the last number may be half written.
  if (!/^\s*\)/.test(text.slice(end, end + 200))) throw new Error('The field file is cut short')
  return values
}

export interface CfdSlice {
  heightMm: number
  /** Cell edges from the room's left face, and from its top face, in mm: `xMm.length - 1` columns. */
  xMm: number[]
  yMm: number[]
  /** Rows from the top of the plan, columns from the left. */
  temperatureC: number[][]
  /** Velocity in m/s, in plan axes: u to the right, v down the plan, w up. */
  u: number[][]
  v: number[][]
  w: number[][]
  speed: number[][]
}

/**
 * The flat slice at `heightMm`, linear between the two layers of cell centres round it (the nearest
 * one within half a cell of the floor or the ceiling). `velocity` and `temperatureK` are the values
 * of the cells in the mesh's order (x fastest, then y, then z), in the case's axes.
 */
export function sliceFields(mesh: CfdMesh, velocity: number[][], temperatureK: number[][], heightMm: number): CfdSlice {
  const [nx, ny, nz] = [mesh.x.length - 1, mesh.y.length - 1, mesh.z.length - 1]
  const height = heightMm / 1000
  if (!Number.isFinite(height) || height < 0 || height > mesh.z[nz] + 1e-9) throw new CfdInputError([`Slice height must be from 0 to ${Math.round(mesh.z[nz] * 1000)} mm`])
  if (velocity.length !== nx * ny * nz || temperatureK.length !== nx * ny * nz) throw new Error('Cells are missing from the field')
  const mz = mesh.z.slice(1).map((v, i) => (v + mesh.z[i]) / 2)
  let low = 0
  while (low < nz - 1 && mz[low + 1] <= height) low++
  const high = Math.min(nz - 1, low + 1)
  const f = high === low ? 0 : Math.min(1, Math.max(0, (height - mz[low]) / (mz[high] - mz[low])))
  const plane = (value: (n: number) => number) =>
    Array.from({ length: ny }, (_, row) =>
      Array.from({ length: nx }, (_, i) => {
        const j = ny - 1 - row
        const a = value(i + nx * (j + ny * low))
        const b = value(i + nx * (j + ny * high))
        return a + (b - a) * f
      }),
    )
  const u = plane((n) => velocity[n][0])
  const v = plane((n) => -velocity[n][1])
  const w = plane((n) => velocity[n][2])
  const D = mesh.y[ny]
  return {
    heightMm,
    xMm: mesh.x.map((e) => Math.round(e * 1e4) / 10),
    yMm: [...mesh.y].reverse().map((e) => Math.round((D - e) * 1e4) / 10),
    temperatureC: plane((n) => temperatureK[n][0] - 273.15),
    u,
    v,
    w,
    speed: u.map((row, r) => row.map((value, i) => Math.hypot(value, v[r][i], w[r][i]))),
  }
}

export interface CfdSolverLog {
  version: string | null
  solverConverged: boolean
  ended: boolean
  fatal: string | null
  iterations: number
  /** The initial residual of each field at the last iteration. */
  residuals: Record<string, number>
}

export function parseSolverLog(log: string): CfdSolverLog {
  const residuals: Record<string, number> = {}
  for (const m of log.matchAll(/Solving for (\w+), Initial residual = ([-+\w.]+)/g)) residuals[m[1]] = Number(m[2])
  const version = /OPENFOAM=(\d+)(?: patch=(\d+))?/.exec(log)
  const times = [...log.matchAll(/^Time = (\d+)/gm)]
  const converged = /SIMPLE solution converged in (\d+) iterations/.exec(log)
  // What follows the line of the first fatal error. Found by hand: a log of many of them on one line would be slow to search.
  const mark = log.indexOf('--> FOAM FATAL')
  const line = mark < 0 ? -1 : log.indexOf('\n', mark)
  const fatal = line < 0 ? null : log.slice(line + 1, line + 401)
  return {
    version: version ? `${version[1]}${version[2] ? ` patch ${version[2]}` : ''}` : null,
    solverConverged: !!converged,
    ended: /^End$/m.test(log),
    fatal: fatal !== null ? fatal.trim() : /Floating point exception(?! trapping)|sigFpe::sigHandler|Segmentation fault/.test(log) ? 'The solver crashed' : null,
    iterations: converged ? Number(converged[1]) : times.length ? Number(times[times.length - 1][1]) : 0,
    residuals,
  }
}

export interface CfdMeshCheck {
  ok: boolean
  cells: number | null
  summary: string
}

export function parseCheckMesh(log: string): CfdMeshCheck {
  const cells = /^\s*cells:\s+(\d+)/m.exec(log)
  const failed = /Failed (\d+) mesh checks?/.exec(log)
  const ok = /Mesh OK\./.test(log) && !failed
  return { ok, cells: cells ? Number(cells[1]) : null, summary: ok ? 'Mesh OK' : failed ? failed[0] : 'checkMesh did not report a sound mesh' }
}

/** The values on the faces of a patch in an ASCII field file of one number each, or null when not written there. */
export function parsePatchValues(text: string, patch: string, faces: number): number[] | null {
  const boundary = text.slice(Math.max(0, text.indexOf('boundaryField')))
  const block = new RegExp(`\\n\\s*${patch}\\s*\\{([^}]*)\\}`).exec(boundary)?.[1]
  if (!block) return null
  const uniform = /\bvalue\s+uniform\s+([^;\s]+)\s*;/.exec(block)
  const list = /\bvalue\s+nonuniform\s+List<scalar>\s*(\d+)\s*\(([^)]*)\)/.exec(block)
  const values = uniform ? Array.from({ length: faces }, () => Number(uniform[1])) : list ? list[2].split(/\s+/).filter(Boolean).map(Number) : null
  return values && values.length === faces && values.every(Number.isFinite) ? values : null
}

// ---------------------------------------------------------------- the verdict

export type CfdStatus = 'converged' | 'unconverged' | 'failed'

export interface CfdChecks {
  mesh: CfdMeshCheck | null
  log: CfdSolverLog | null
  /** Volume in and out, in m3/s, and |out - in| / in. */
  mass: { inletM3s: number; outletM3s: number; imbalance: number } | null
  /** Heat carried out less heat brought in, against what the surfaces give. Null when a surface has a fixed temperature (not checkable here). */
  energy: { expectedW: number; carriedW: number; errorW: number } | null
  outletTemperatureC: number | null
}

export const MASS_TOLERANCE = 0.001

/** The heat balance may be this far out: 5% of the heat, or what a 0.1 K difference carries, whichever is more. */
export const energyToleranceW = (c: CfdCase): number => Math.max(0.05 * Math.abs(c.heatW), 0.1 * AIR.rho * AIR.cp * c.flowM3s)

/** `fields` are the texts of the last written `phi` and `T` files. */
export function cfdChecks(c: CfdCase, logs: { checkMesh?: string; solver?: string }, fields: { phi?: string; T?: string } = {}): CfdChecks {
  const patch = (text: string | undefined, name: 'inlet' | 'outlet') => (text === undefined ? null : parsePatchValues(text, name, name === 'inlet' ? c.mesh.inletFaces : c.mesh.outletFaces))
  const total = (values: number[]) => values.reduce((a, b) => a + b, 0)
  const inflow = patch(fields.phi, 'inlet')
  const outflow = patch(fields.phi, 'outlet')
  const outT = patch(fields.T, 'outlet')
  // phi is positive out of the domain.
  const mass = inflow && outflow && total(inflow) !== 0 ? { inletM3s: -total(inflow), outletM3s: total(outflow), imbalance: Math.abs(total(outflow) + total(inflow)) / Math.abs(total(inflow)) } : null
  // The mixed temperature of what leaves, weighted by the flow through each face.
  const outK = outT && outflow && mass && mass.outletM3s !== 0 ? total(outT.map((t, i) => t * outflow[i])) / mass.outletM3s : null
  const carried = outK === null || !mass ? null : AIR.rho * AIR.cp * mass.outletM3s * (outK - 273.15 - c.input.inlet.temperatureC)
  return {
    mesh: logs.checkMesh === undefined ? null : parseCheckMesh(logs.checkMesh),
    log: logs.solver === undefined ? null : parseSolverLog(logs.solver),
    mass,
    energy: c.energyCheckable && carried !== null ? { expectedW: c.heatW, carriedW: carried, errorW: carried - c.heatW } : null,
    outletTemperatureC: outK === null ? null : outK - 273.15,
  }
}

/** 'converged' only when nothing at all speaks against it; `reasons` says what does. */
export function judgeCfdRun(c: CfdCase, checks: CfdChecks): { status: CfdStatus; reasons: string[] } {
  const { mesh, log, mass, energy } = checks
  const failed: string[] = []
  if (!mesh) failed.push('The mesh was not checked')
  else if (!mesh.ok) failed.push(`Mesh check: ${mesh.summary}`)
  else if (mesh.cells !== c.mesh.cells) failed.push(`The mesh has ${mesh.cells} cells, ${c.mesh.cells} were asked for`)
  if (!log) failed.push('The solver did not run')
  else if (log.fatal) failed.push(`Solver error: ${log.fatal}`)
  else if (!log.ended) failed.push('The solver did not finish')
  if (failed.length) return { status: 'failed', reasons: failed }
  const doubts: string[] = []
  if (!log!.solverConverged) doubts.push(`Residual targets not reached in ${log!.iterations} iterations`)
  if (!mass) doubts.push('Mass balance could not be read')
  else {
    if (mass.imbalance > MASS_TOLERANCE) doubts.push(`Mass balance off by ${(mass.imbalance * 100).toFixed(2)}%`)
    if (Math.abs(mass.inletM3s - c.flowM3s) > c.flowM3s * MASS_TOLERANCE) doubts.push(`The inlet let in ${mass.inletM3s.toFixed(4)} m3/s, not the airflow asked for (${c.flowM3s.toFixed(4)} m3/s)`)
  }
  if (c.energyCheckable) {
    if (!energy) doubts.push('Heat balance could not be read')
    else if (Math.abs(energy.errorW) > energyToleranceW(c)) doubts.push(`Heat balance off by ${energy.errorW.toFixed(0)} W`)
  }
  return { status: doubts.length ? 'unconverged' : 'converged', reasons: doubts }
}

export interface CfdResult {
  scenario: string
  status: CfdStatus
  /** Why it is not converged; empty when it is. */
  reasons: string[]
  solver: { name: string; version: string | null; packageVersion: string | null }
  checks: CfdChecks
  /** Null when the run failed. When 'unconverged', the numbers are not a result: show them only so flagged. */
  slice: CfdSlice | null
  inlet: CfdOpening
  outlet: CfdOpening
  flowM3s: number
  inletSpeedMs: number
  supplyTemperatureC: number
  cells: number
  assumptions: string[]
}

// ---------------------------------------------------------------- the picture

// Control characters are not allowed in XML at all, so they become spaces.
const escape = (s: string) => s.replace(/[\u0000-\u001f\ufffe\uffff]/g, ' ').replace(/[<>&"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** Blue through white to red for temperature, pale to dark blue for speed. */
function colour(t: number, quantity: 'temperature' | 'speed'): string {
  const stops = quantity === 'temperature' ? [[44, 92, 170], [146, 190, 222], [245, 242, 230], [240, 165, 110], [180, 45, 40]] : [[244, 249, 252], [178, 212, 232], [100, 165, 208], [42, 105, 170], [14, 42, 100]]
  const at = Math.min(0.999999, Math.max(0, t)) * (stops.length - 1)
  const i = Math.floor(at)
  return `rgb(${stops[i].map((v, c) => Math.round(v + (stops[i + 1][c] - v) * (at - i))).join(',')})`
}

/**
 * The slice of a result as a heatmap seen in plan, with its legend, units, scenario, solver and
 * status. Arrows are the horizontal velocity. Throws when the result has no slice (a failed run).
 */
export function renderCfdSliceSvg(result: CfdResult, options: { quantity?: 'temperature' | 'speed' } = {}): string {
  const { slice } = result
  if (!slice) throw new Error(`There is nothing to draw: the run ${result.status}. ${result.reasons.join('; ')}`)
  const quantity = options.quantity ?? 'temperature'
  const values = quantity === 'temperature' ? slice.temperatureC : slice.speed
  const unit = quantity === 'temperature' ? '°C' : 'm/s'
  const all = values.flat()
  const lowest = quantity === 'speed' ? 0 : all.reduce((a, b) => Math.min(a, b), Infinity)
  const highest = all.reduce((a, b) => Math.max(a, b), -Infinity)
  // The scale spans at least 1 °C or 0.1 m/s, so that round-off is not painted as hot and cold.
  const span = quantity === 'speed' ? 0.1 : 1
  const widen = Math.max(0, span - (highest - lowest))
  const min = quantity === 'speed' ? 0 : lowest - widen / 2
  const max = quantity === 'speed' ? highest + widen : highest + widen / 2
  const [wMm, dMm] = [slice.xMm[slice.xMm.length - 1], slice.yMm[slice.yMm.length - 1]]
  const scale = 560 / Math.max(wMm, dMm)
  const ok = result.status === 'converged'
  // Every reason whole, broken into lines.
  const why = ok ? [] : (result.reasons.join('; ').match(/.{1,110}(?:\s|$)|\S{1,110}/g) ?? [])
  const [left, top, pw, ph] = [30, 112 + Math.max(0, why.length - 1) * 16, wMm * scale, dMm * scale]
  const width = Math.max(780, left + pw + 130)
  const height = top + Math.max(ph, 240) + 90
  const n = (v: number) => String(Math.round(v * 100) / 100)
  const text = (x: number, y: number, s: string, more = '') => `<text x="${n(x)}" y="${n(y)}" ${more}>${escape(s)}</text>`
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}" font-family="sans-serif" font-size="12" fill="#222">`, `<rect width="100%" height="100%" fill="#fff"/>`]
  out.push(text(left, 22, `${result.scenario}: ${quantity === 'temperature' ? 'air temperature' : 'air speed'} at ${n(slice.heightMm)} mm above the floor`, 'font-size="15"'))
  out.push(text(left, 41, `${result.solver.name}, OpenFOAM ${result.solver.version ?? 'version unknown'}, ${result.cells} cells. Estimate, not validated against measurements.`))
  out.push(text(left, 58, `Supply ${result.flowM3s.toFixed(3)} m3/s at ${n(result.supplyTemperatureC)} °C, ${result.inletSpeedMs.toFixed(2)} m/s`))
  const passed = result.checks.energy ? 'residuals, mass, heat and mesh checks passed' : 'residuals, mass and mesh checks passed; heat balance not checked'
  out.push(text(left, 77, ok ? `CONVERGED (${passed})` : 'NOT CONVERGED: these values are not a result', `font-size="13" fill="${ok ? '#176b2c' : '#b00020'}"`))
  why.forEach((line, i) => out.push(text(left, 93 + i * 16, line.trim(), 'fill="#b00020"')))
  for (let r = 0; r + 1 < slice.yMm.length; r++)
    for (let i = 0; i + 1 < slice.xMm.length; i++) {
      const t = max > min ? (values[r][i] - min) / (max - min) : 0.5
      // A hair larger than the cell, so that no seam shows between cells.
      out.push(`<rect x="${n(left + slice.xMm[i] * scale)}" y="${n(top + slice.yMm[r] * scale)}" width="${n((slice.xMm[i + 1] - slice.xMm[i]) * scale + 0.4)}" height="${n((slice.yMm[r + 1] - slice.yMm[r]) * scale + 0.4)}" fill="${colour(t, quantity)}"/>`)
    }
  const fastest = slice.u.reduce((m, row, r) => row.reduce((mm, u, i) => Math.max(mm, Math.hypot(u, slice.v[r][i])), m), 0)
  const step = Math.max(1, Math.round((slice.xMm.length - 1) / 18))
  if (fastest > 0)
    for (let r = Math.floor(step / 2); r + 1 < slice.yMm.length; r += step)
      for (let i = Math.floor(step / 2); i + 1 < slice.xMm.length; i += step) {
        const x = left + ((slice.xMm[i] + slice.xMm[i + 1]) / 2) * scale
        const y = top + ((slice.yMm[r] + slice.yMm[r + 1]) / 2) * scale
        const [dx, dy] = [(slice.u[r][i] / fastest) * 26, (slice.v[r][i] / fastest) * 26]
        if (Math.hypot(dx, dy) < 1) continue
        out.push(`<path d="M${n(x - dx / 2)} ${n(y - dy / 2)}l${n(dx)} ${n(dy)}" stroke="#111" stroke-width="1" fill="none"/><circle cx="${n(x + dx / 2)}" cy="${n(y + dy / 2)}" r="1.7" fill="#111"/>`)
      }
  out.push(`<rect x="${left}" y="${top}" width="${n(pw)}" height="${n(ph)}" fill="none" stroke="#222" stroke-width="2"/>`)
  for (const [o, label, ink] of [[result.inlet, 'inlet', '#008a5a'], [result.outlet, 'outlet', '#7a3fb0']] as const) {
    const [a, b] = [o.offsetMm * scale, (o.offsetMm + o.widthMm) * scale]
    const d = o.wall === 'left' ? `M${left} ${n(top + a)}V${n(top + b)}` : o.wall === 'right' ? `M${n(left + pw)} ${n(top + a)}V${n(top + b)}` : o.wall === 'top' ? `M${n(left + a)} ${top}H${n(left + b)}` : `M${n(left + a)} ${n(top + ph)}H${n(left + b)}`
    out.push(`<path d="${d}" stroke="${ink}" stroke-width="7" fill="none"><title>${label}, ${n(o.bottomMm)} to ${n(o.bottomMm + o.heightMm)} mm above the floor</title></path>`)
  }
  out.push(text(left, top + ph + 18, `Room ${(wMm / 1000).toFixed(2)} m wide × ${(dMm / 1000).toFixed(2)} m deep. Green: inlet (${n(result.inlet.bottomMm)} mm up). Purple: outlet (${n(result.outlet.bottomMm)} mm up).`))
  if (fastest > 0) out.push(text(left, top + ph + 36, `Arrows: horizontal velocity, longest = ${fastest.toFixed(2)} m/s`))
  const lx = left + pw + 24
  out.push(text(lx, top - 4, unit))
  for (let i = 0; i < 40; i++) out.push(`<rect x="${n(lx)}" y="${n(top + 4 + i * 5)}" width="18" height="5.4" fill="${colour(1 - (i + 0.5) / 40, quantity)}"/>`)
  for (let i = 0; i <= 4; i++) out.push(text(lx + 24, top + 8 + i * 50, (max - ((max - min) * i) / 4).toFixed(quantity === 'speed' ? 2 : 1)))
  out.push('</svg>')
  return out.join('\n')
}
