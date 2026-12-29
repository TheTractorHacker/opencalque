import type { FlowThresholds } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import type { FlowViewOptions } from '../options'
import { SAMPLE, type FieldTextures } from './field'
import type { Look } from './particles'
import type { FlowLayer, FlowLayerData } from './types'

/*
 * Where the air hardly moves, as a haze through the room: the card walks each line of sight through
 * the field. Three classes, so that still air is not taken for comfort: stagnant (below
 * `stagnantMs`), calm (up to `draughtMs`, shown only in the occupied zone, and faintly) and draughty
 * (above). The thresholds are chosen ones, not a standard's verdict.
 */

export const STAGNATION_COLOURS = { stagnant: '#b45cff', calm: '#35c79a', draughty: '#ffb13d' }

export type AirClass = 'stagnant' | 'calm' | 'draughty'
export const classOf = (speedMs: number, t: FlowThresholds): AirClass => (speedMs < t.stagnantMs ? 'stagnant' : speedMs <= t.draughtMs ? 'calm' : 'draughty')

const VERTEX = /* glsl */ `
  uniform vec2 uOffset;
  uniform float uBase;
  varying vec3 vAir;
  void main() {
    vAir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position.x + uOffset.x, position.z + uBase, position.y + uOffset.y, 1.0);
  }
`

const FRAGMENT = /* glsl */ `
  ${SAMPLE}
  uniform vec3 uEye;
  uniform float uStagnant, uDraught, uOccupied;
  varying vec3 vAir;
  void main() {
    vec3 ray = normalize(vAir - uEye);
    vec3 top = uCell * uSize;
    vec3 a = (vec3(0.0) - uEye) / ray, b = (top - uEye) / ray;
    vec3 lo = min(a, b), hi = max(a, b);
    float enter = max(0.0, max(lo.x, max(lo.y, lo.z)));
    float leave = min(hi.x, min(hi.y, hi.z));
    if (leave <= enter) discard;
    float stride = max(uCell * 0.6, (leave - enter) / 160.0);
    float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    vec3 sum = vec3(0.0);
    float alpha = 0.0;
    for (float t = enter + stride * jitter; t < leave && alpha < 0.82; t += stride) {
      vec3 p = uEye + ray * t;
      vec4 s = textureLod(uVel, uvw(p), 0.0);
      if (s.a < 0.6 || walled(p) || shownAt(p) < 0.5) continue;
      float speed = length(s.rgb) / s.a;
      vec3 colour;
      float density;
      if (speed < uStagnant) {
        colour = vec3(0.706, 0.361, 1.0);
        density = 1.7;
      } else if (speed > uDraught) {
        colour = vec3(1.0, 0.694, 0.239);
        density = 0.09;
      } else {
        if (p.z > uOccupied) continue;
        colour = vec3(0.208, 0.78, 0.604);
        density = 0.06;
      }
      float here = 1.0 - exp(-density * stride);
      sum += (1.0 - alpha) * here * colour;
      alpha += (1.0 - alpha) * here;
    }
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(sum / alpha, alpha);
  }
`

export class StagnationLayer implements FlowLayer {
  readonly object = new THREE.Group()
  private material: THREE.ShaderMaterial
  private box: THREE.Mesh
  private size = ''

  constructor(textures: FieldTextures, look: Look) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...textures.uniforms, uBg: look.uBg, uEye: { value: new THREE.Vector3() }, uStagnant: { value: 0.05 }, uDraught: { value: 0.2 }, uOccupied: { value: 1.8 }, uOffset: { value: new THREE.Vector2() }, uBase: { value: 0 } },
      transparent: true,
      // The far faces: they are there with the eye inside the room too.
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
    })
    this.box = new THREE.Mesh(new THREE.BufferGeometry(), this.material)
    this.box.frustumCulled = false
    this.box.renderOrder = 3
    this.object.add(this.box)
  }

  setData({ field, centre }: FlowLayerData): void {
    const u = this.material.uniforms
    u.uOffset.value.set((field.originMm.x - centre.x) / 1000, (field.originMm.y - centre.y) / 1000)
    u.uBase.value = field.originMm.z / 1000
    const [w, d, h] = [field.nx, field.ny, field.nz].map((n) => (n * field.cellMm) / 1000)
    const size = `${w} ${d} ${h}`
    if (size === this.size) return
    this.size = size
    // Stored in the air's axes (x, y, up), which the vertex shader turns back into the scene's.
    const made = new THREE.BoxGeometry(w, h, d).translate(w / 2, h / 2, d / 2)
    const position = made.getAttribute('position') as THREE.BufferAttribute
    for (let i = 0; i < position.count; i++) position.setXYZ(i, position.getX(i), position.getZ(i), position.getY(i))
    this.box.geometry.dispose()
    this.box.geometry = made
  }

  setOptions({ thresholds }: FlowViewOptions): void {
    const u = this.material.uniforms
    u.uStagnant.value = thresholds.stagnantMs
    u.uDraught.value = thresholds.draughtMs
    u.uOccupied.value = thresholds.occupiedMm / 1000
  }

  tick(_dt: number, camera: THREE.Camera): void {
    const u = this.material.uniforms
    const eye = camera.position
    u.uEye.value.set(eye.x - u.uOffset.value.x, eye.z - u.uOffset.value.y, eye.y - u.uBase.value)
  }

  dispose(): void {
    this.object.removeFromParent()
    this.box.geometry.dispose()
    this.material.dispose()
  }
}
