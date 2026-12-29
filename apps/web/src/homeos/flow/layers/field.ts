import type { FlowField, FlowSetup } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import { airPlan, walledIn, type AirPlan } from '../airPlan'
import { inPolygon } from '../setup'

/*
 * The one state of the air, as the graphics card reads it: every layer samples these textures, none
 * keeps a copy of its own. Velocity and the scalars are multiplied by 1 in air and 0 in a solid, so
 * that the card's own interpolation, divided by the interpolated 1-or-0, is the solid-aware one of
 * `sampleFieldInto`.
 *
 * Positions in the shaders are in metres from the field's min corner, plan axes (x, y, z up).
 */

const CELLS_ACROSS = 1024
const toHalf = THREE.DataUtils.toHalfFloat

function volume(data: Uint16Array<ArrayBuffer>, nx: number, ny: number, nz: number): THREE.Data3DTexture {
  const made = new THREE.Data3DTexture(data, nx, ny, nz)
  made.format = THREE.RGBAFormat
  made.type = THREE.HalfFloatType
  made.minFilter = made.magFilter = THREE.LinearFilter
  made.unpackAlignment = 1
  made.needsUpdate = true
  return made
}

export class FieldTextures {
  field: FlowField | null = null
  /** The greatest speed of any cell, m/s: what sets how finely a particle's step is cut. */
  maxSpeed = 0
  /** The fluid cells, 3 indices each, for particles to be born anywhere in the air. */
  cells = new Float32Array(CELLS_ACROSS * 4)
  cellCount = 0
  /** 255 over the plan cells that are shown: all, or those of the isolated room. */
  mask = new Uint8Array(1)
  private room = ''
  /** The walls as drawn, held to beside the cells (`airPlan.ts`). */
  plan: AirPlan | null = null
  private planned = ''
  readonly uniforms = {
    uVel: { value: volume(new Uint16Array(4), 1, 1, 1) },
    uScalar: { value: volume(new Uint16Array(4), 1, 1, 1) },
    uTurb: { value: volume(new Uint16Array(4), 1, 1, 1) },
    uMask: { value: maskTexture(new Uint8Array(1), 1, 1) },
    uCells: { value: cellTexture(this.cells) },
    uCellCount: { value: 0 },
    uSize: { value: new THREE.Vector3(1, 1, 1) },
    uCell: { value: 1 },
    uHasTurb: { value: 0 },
    uPlan: { value: planTexture(new Float32Array([-1e6, 1e6]), 1, 1) },
    uPlanSize: { value: new THREE.Vector2(1, 1) },
    uPlanPitch: { value: 1e6 },
  }

  /** Holds what is drawn of the air to the walls of a setup; with none, to the solver's cells alone. */
  walls(setup: FlowSetup | null): void {
    const field = this.field
    if (!field) return
    const key = setup ? JSON.stringify([setup.rooms ?? [setup.outline, setup.holes], setup.doorways, setup.heightMm, field.nx, field.ny, field.cellMm, field.originMm]) : ''
    if (key === this.planned) return
    this.planned = key
    this.plan = setup ? airPlan(setup, field) : null
    const u = this.uniforms
    u.uPlan.value.dispose()
    u.uPlan.value = this.plan ? planTexture(this.plan.data, this.plan.nx, this.plan.ny) : planTexture(new Float32Array([-1e6, 1e6]), 1, 1)
    u.uPlanSize.value.set(this.plan?.nx ?? 1, this.plan?.ny ?? 1)
    u.uPlanPitch.value = this.plan?.pitch ?? 1e6
  }

  /** Whether a point (metres from the field's corner) is in a wall as drawn. */
  readonly walled = (x: number, y: number, z: number): boolean => !!this.plan && walledIn(this.plan, x, y, z)

  set(field: FlowField): void {
    const { nx, ny, nz } = field
    const n = nx * ny * nz
    const u = this.uniforms
    const image = u.uVel.value.image
    if (image.width !== nx || image.height !== ny || image.depth !== nz) {
      for (const key of ['uVel', 'uScalar', 'uTurb'] as const) {
        u[key].value.dispose()
        u[key].value = volume(new Uint16Array(n * 4), nx, ny, nz)
      }
      this.mask = new Uint8Array(nx * ny).fill(255)
      u.uMask.value.dispose()
      u.uMask.value = maskTexture(this.mask, nx, ny)
      this.room = ''
    }
    const vel = u.uVel.value.image.data as Uint16Array
    const scalar = u.uScalar.value.image.data as Uint16Array
    const turb = u.uTurb.value.image.data as Uint16Array
    if (this.cells.length < n * 4) {
      this.cells = new Float32Array(Math.ceil(n / CELLS_ACROSS) * CELLS_ACROSS * 4)
      u.uCells.value.dispose()
      u.uCells.value = cellTexture(this.cells)
    }
    let count = 0
    let fastest = 0
    for (let c = 0; c < n; c++) {
      const air = !field.solid[c]
      const aged = air && !!field.age && Number.isFinite(field.age[c])
      for (let a = 0; a < 3; a++) vel[c * 4 + a] = toHalf(air ? field.velocity[c * 3 + a] : 0)
      vel[c * 4 + 3] = toHalf(air ? 1 : 0)
      scalar[c * 4] = toHalf(air ? field.temperature[c] : 0)
      scalar[c * 4 + 1] = toHalf(air && field.pressure ? field.pressure[c] : 0)
      scalar[c * 4 + 2] = toHalf(aged ? Math.min(60000, field.age![c]) : 0)
      scalar[c * 4 + 3] = toHalf(aged ? 1 : 0)
      turb[c * 4] = toHalf(air && field.turbulence ? field.turbulence[c] : 0)
      if (!air) continue
      fastest = Math.max(fastest, Math.hypot(field.velocity[c * 3], field.velocity[c * 3 + 1], field.velocity[c * 3 + 2]))
      this.cells[count * 4] = c % nx
      this.cells[count * 4 + 1] = Math.floor(c / nx) % ny
      this.cells[count * 4 + 2] = Math.floor(c / (nx * ny))
      count++
    }
    this.cellCount = count
    this.maxSpeed = fastest
    u.uCellCount.value = count
    u.uCells.value.needsUpdate = true
    u.uVel.value.needsUpdate = u.uScalar.value.needsUpdate = u.uTurb.value.needsUpdate = true
    u.uSize.value.set(nx, ny, nz)
    u.uCell.value = field.cellMm / 1000
    u.uHasTurb.value = field.turbulence ? 1 : 0
    this.field = field
  }

  /** Shows only what stands over one room of a whole home; all of it when there is no such room. */
  isolate(setup: FlowSetup | null, roomId: string | null): void {
    const field = this.field
    if (!field) return
    const room = setup?.rooms?.find((r) => r.id === roomId)
    const key = room ? JSON.stringify([room.outline, room.holes]) : 'all'
    if (key === this.room) return
    this.room = key
    for (let c = 0; c < field.nx * field.ny; c++) {
      const p = { x: field.originMm.x + ((c % field.nx) + 0.5) * field.cellMm, y: field.originMm.y + (Math.floor(c / field.nx) + 0.5) * field.cellMm }
      this.mask[c] = !room || (inPolygon(p, room.outline) && !room.holes.some((h) => inPolygon(p, h))) ? 255 : 0
    }
    this.uniforms.uMask.value.needsUpdate = true
  }

  /** Whether the plan cell at a point (plan mm) is shown. */
  shows(x: number, y: number): boolean {
    const f = this.field
    if (!f) return false
    const i = Math.floor((x - f.originMm.x) / f.cellMm)
    const j = Math.floor((y - f.originMm.y) / f.cellMm)
    return i >= 0 && i < f.nx && j >= 0 && j < f.ny && this.mask[i + f.nx * j] > 0
  }

  dispose(): void {
    for (const u of [this.uniforms.uVel, this.uniforms.uScalar, this.uniforms.uTurb, this.uniforms.uMask, this.uniforms.uCells, this.uniforms.uPlan]) u.value.dispose()
    this.field = null
  }
}

function maskTexture(data: Uint8Array<ArrayBufferLike>, nx: number, ny: number): THREE.DataTexture {
  const made = new THREE.DataTexture(data as Uint8Array<ArrayBuffer>, nx, ny, THREE.RedFormat, THREE.UnsignedByteType)
  made.unpackAlignment = 1
  made.minFilter = made.magFilter = THREE.LinearFilter
  made.needsUpdate = true
  return made
}

function planTexture(data: Float32Array<ArrayBufferLike>, nx: number, ny: number): THREE.DataTexture {
  const made = new THREE.DataTexture(data as Float32Array<ArrayBuffer>, nx, ny, THREE.RGFormat, THREE.FloatType)
  made.needsUpdate = true
  return made
}

function cellTexture(data: Float32Array<ArrayBufferLike>): THREE.DataTexture {
  const made = new THREE.DataTexture(data as Float32Array<ArrayBuffer>, CELLS_ACROSS, data.length / 4 / CELLS_ACROSS, THREE.RGBAFormat, THREE.FloatType)
  made.needsUpdate = true
  return made
}

/** What every shader that reads the air begins with. */
export const SAMPLE = /* glsl */ `
  precision highp sampler3D;
  uniform sampler3D uVel, uScalar;
  uniform sampler2D uMask;
  uniform vec3 uSize;
  uniform float uCell;
  uniform sampler2D uPlan;
  uniform vec2 uPlanSize;
  uniform float uPlanPitch;
  vec3 uvw(vec3 p) { return p / (uCell * uSize); }
  bool cellSolid(vec3 p) {
    ivec3 c = ivec3(floor(p / uCell));
    if (any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, ivec3(uSize)))) return true;
    return texelFetch(uVel, c, 0).a < 0.5;
  }
  // In a wall, the floor or the ceiling as they are drawn: the cells are coarser than a wall (\`airPlan.ts\`).
  bool walled(vec3 p) {
    ivec2 c = ivec2(floor(p.xy / uPlanPitch));
    if (any(lessThan(c, ivec2(0))) || any(greaterThanEqual(c, ivec2(uPlanSize)))) return true;
    vec2 air = texelFetch(uPlan, c, 0).rg;
    return p.z < air.x || p.z > air.y;
  }
  bool solidAt(vec3 p) { return cellSolid(p) || walled(p); }
  // Every cell the step goes through, face to face, so that none passes between two solid cells that
  // touch at an edge (a slanting wall, a junction). A step is half a cell at most: a face an axis.
  // The walls as drawn are thinner than a cell: looked at half way and at its end.
  bool open(vec3 p, vec3 d) {
    vec3 a = floor(p / uCell), b = floor((p + d) / uCell);
    bvec3 crossing = notEqual(a, b);
    vec3 t = mix(vec3(2.0), (max(a, b) * uCell - p) / mix(vec3(1.0), d, crossing), crossing);
    vec3 c = a;
    for (int n = 0; n < 3; n++) {
      int axis = t.x <= t.y && t.x <= t.z ? 0 : t.y <= t.z ? 1 : 2;
      if (t[axis] > 1.5) break;
      c[axis] = b[axis];
      if (cellSolid((c + 0.5) * uCell)) return false;
      t[axis] = 2.0;
    }
    return !walled(p + d * 0.5) && !solidAt(p + d);
  }
  // Whether a piece of a trail lies in air all along, taken half a cell at a time (\`clearChord\`).
  bool clearChord(vec3 from, vec3 to) {
    vec3 d = to - from;
    int pieces = int(clamp(ceil(max(abs(d.x), max(abs(d.y), abs(d.z))) / (uCell * 0.5)), 1.0, 16.0));
    d /= float(pieces);
    for (int n = 0; n < 16; n++) {
      if (n >= pieces) break;
      if (!open(from + d * float(n), d)) return false;
    }
    return true;
  }
  vec3 velAt(vec3 p) {
    vec4 s = textureLod(uVel, uvw(p), 0.0);
    return s.a > 1e-3 ? s.rgb / s.a : vec3(0.0);
  }
  // 0 speed, 1 temperature, 2 pressure, 3 age, as KINDS; far below any value where there is none.
  float valueAt(vec3 p, float kind) {
    if (kind < 0.5) return length(velAt(p));
    float air = textureLod(uVel, uvw(p), 0.0).a;
    vec4 s = textureLod(uScalar, uvw(p), 0.0);
    if (kind > 2.5) return s.a > 1e-3 ? s.b / s.a : -1e9;
    return air > 1e-3 ? (kind < 1.5 ? s.r : s.g) / air : -1e9;
  }
  float shownAt(vec3 p) { return step(0.5, textureLod(uMask, p.xy / (uCell * uSize.xy), 0.0).r); }
`
