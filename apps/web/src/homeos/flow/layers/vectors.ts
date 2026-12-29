import { sampleFieldInto } from '@opencalque/homeos/airflow'
import type { FlowField } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { colourInto } from '../colors'
import type { FlowViewOptions } from '../options'
import type { FieldTextures } from './field'
import type { FlowLayer, FlowLayerData } from './types'

/* Arrows of the air on an even grid: along its way, longer the faster, coloured by the quantity chosen. One instanced mesh. */

const MOST = 12_000
/** Slower than this, m/s, there is no way to point. */
const STILL = 0.01

export interface Arrow {
  /** Plan mm. */
  at: [number, number, number]
  /** Unit, plan axes. */
  way: [number, number, number]
  speed: number
  value: number
}

/** The arrows of a field, on a grid of `spacingMm` (widened when there would be too many) centred over it. */
export function arrowsOf(field: FlowField, spacingMm: number, by: FlowViewOptions['colourBy'], shows: (x: number, y: number, z: number) => boolean = () => true): { spacingMm: number; arrows: Arrow[] } {
  const size = [field.nx, field.ny, field.nz].map((n) => n * field.cellMm)
  let spacing = Math.max(field.cellMm, spacingMm)
  const counts = () => size.map((s) => Math.max(1, Math.floor(s / spacing)))
  while (counts().reduce((a, b) => a * b) > MOST) spacing *= 1.15
  const [nx, ny, nz] = counts()
  const first = [field.originMm.x, field.originMm.y, field.originMm.z].map((o, a) => o + (size[a] - ([nx, ny, nz][a] - 1) * spacing) / 2)
  const out = new Float64Array(4)
  const arrows: Arrow[] = []
  const scalar = by === 'pressure' ? field.pressure : by === 'age' ? field.age : undefined
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const at: Arrow['at'] = [first[0] + i * spacing, first[1] + j * spacing, first[2] + k * spacing]
        if (!shows(at[0], at[1], at[2]) || !sampleFieldInto(field, at[0], at[1], at[2], out)) continue
        const speed = Math.hypot(out[0], out[1], out[2])
        if (speed < STILL) continue
        const cell = [0, 1, 2].map((a) => Math.floor((at[a] - [field.originMm.x, field.originMm.y, field.originMm.z][a]) / field.cellMm))
        const value = by === 'speed' ? speed : by === 'temperature' ? out[3] : (scalar?.[cell[0] + field.nx * (cell[1] + field.ny * cell[2])] ?? NaN)
        arrows.push({ at, way: [out[0] / speed, out[1] / speed, out[2] / speed], speed, value })
      }
    }
  }
  return { spacingMm: spacing, arrows }
}

/** An arrow of length 1 along +y, centred. */
function arrowShape(): THREE.BufferGeometry {
  const shaft = new THREE.CylinderGeometry(0.045, 0.045, 0.62, 6).translate(0, -0.19, 0)
  const head = new THREE.ConeGeometry(0.16, 0.38, 8).translate(0, 0.31, 0)
  const made = mergeGeometries([shaft, head])
  shaft.dispose()
  head.dispose()
  return made
}

export class VectorLayer implements FlowLayer {
  readonly object = new THREE.Group()
  private shape = arrowShape()
  private paint = new THREE.MeshLambertMaterial({ emissive: 0x223048 })
  private mesh: THREE.InstancedMesh | null = null
  private data: FlowLayerData | null = null
  private options: FlowViewOptions | null = null
  private dirty = false

  constructor(private textures: FieldTextures) {}

  setData(data: FlowLayerData): void {
    this.data = data
    this.dirty = true
  }

  setOptions(options: FlowViewOptions): void {
    this.options = options
    this.dirty = true
  }

  /** Built when next shown: nothing is worked out for arrows nobody sees. */
  tick(): void {
    const { data, options } = this
    if (!this.dirty || !data || !options || !this.object.visible) return
    this.dirty = false
    const { field, centre, range } = data
    const { arrows, spacingMm } = arrowsOf(field, options.vectors.spacingMm, options.colourBy, (x, y, z) => this.textures.shows(x, y) && !this.textures.walled((x - field.originMm.x) / 1000, (y - field.originMm.y) / 1000, (z - field.originMm.z) / 1000))
    if (!this.mesh || this.mesh.instanceMatrix.count < arrows.length) {
      this.drop()
      this.mesh = new THREE.InstancedMesh(this.shape, this.paint, Math.max(64, Math.ceil(arrows.length * 1.3)))
      this.mesh.frustumCulled = false
      this.mesh.renderOrder = 3
      this.object.add(this.mesh)
    }
    const up = new THREE.Vector3(0, 1, 0)
    const way = new THREE.Vector3()
    const turn = new THREE.Quaternion()
    const at = new THREE.Vector3()
    const size = new THREE.Vector3()
    const matrix = new THREE.Matrix4()
    const colour = new THREE.Color()
    const rgb = new Float32Array(3)
    const top = Math.max(0.05, options.colourBy === 'speed' ? range[1] : 0.5)
    arrows.forEach((a, i) => {
      way.set(a.way[0], a.way[2], a.way[1]).normalize()
      turn.setFromUnitVectors(up, way)
      at.set((a.at[0] - centre.x) / 1000, a.at[2] / 1000, (a.at[1] - centre.y) / 1000)
      const long = (spacingMm / 1000) * 0.92 * Math.max(0.22, Math.min(1, Math.sqrt(a.speed / top)))
      size.set(long * 0.8, long, long * 0.8)
      this.mesh!.setMatrixAt(i, matrix.compose(at, turn, size))
      if (Number.isFinite(a.value)) colourInto(options.colourBy, a.value, range, rgb, 0)
      else rgb.set([0.55, 0.58, 0.63])
      this.mesh!.setColorAt(i, colour.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace))
    })
    this.mesh.count = arrows.length
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  private drop(): void {
    this.mesh?.removeFromParent()
    this.mesh?.dispose()
    this.mesh = null
  }

  dispose(): void {
    this.drop()
    this.object.removeFromParent()
    this.shape.dispose()
    this.paint.dispose()
  }
}
