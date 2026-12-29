import * as THREE from 'three'
import type { Label } from './room'

/*
 * The names of the things in the room, set out to either side of it with a line to each, so that
 * they do not lie over the air. Drawn on a canvas over the picture, and into the pictures saved.
 */

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** `room` is where the room lies on the picture, `keep` what no label may cover, all in CSS pixels. */
export function drawLabels(canvas: HTMLCanvasElement, labels: Label[], camera: THREE.Camera, size: { width: number; height: number }, room: Box, keep: Box[]): void {
  const ratio = Math.min(window.devicePixelRatio, 2)
  const { width, height } = size
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
  }
  const g = canvas.getContext('2d')!
  g.setTransform(ratio, 0, 0, ratio, 0, 0)
  g.clearRect(0, 0, width, height)
  g.font = '11px system-ui, sans-serif'
  g.textBaseline = 'middle'
  const PAD = 10
  const HIGH = 19
  const anchors = labels.flatMap((label) => {
    const p = label.at.clone().project(camera)
    return p.z > 1 ? [] : [{ label, anchor: { x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height } }]
  })
  // Highest first: each takes the place outside the room, to a side of it, above or below, with the
  // shortest line that is free.
  const taken = [...keep]
  const free = (b: Box) => b.left >= PAD && b.right <= width - PAD && b.top >= PAD && b.bottom <= height - PAD && !taken.some((t) => b.left < t.right + 4 && b.right > t.left - 4 && b.top < t.bottom + 4 && b.bottom > t.top - 4)
  const placed = anchors
    .sort((a, b) => a.anchor.y - b.anchor.y)
    .map(({ label, anchor }) => {
      const wide = Math.ceil(g.measureText(label.text).width) + 18
      const spots: { x: number; y: number; cost: number }[] = []
      for (const lift of [-24, -48, 0, 24, -72, 48, 72]) {
        const y = anchor.y - HIGH / 2 + lift
        for (const x of [Math.min(anchor.x - wide - 24, room.left - wide - 10), Math.max(anchor.x + 24, room.right + 10)]) {
          const held = Math.max(PAD, Math.min(width - PAD - wide, x))
          spots.push({ x: held, y, cost: Math.hypot(held + wide / 2 - anchor.x, y - anchor.y) })
        }
      }
      for (const shift of [0, -60, 60, -130, 130]) {
        for (const y of [room.top - HIGH - 12, room.bottom + 12]) spots.push({ x: anchor.x - wide / 2 + shift, y, cost: Math.hypot(shift, y - anchor.y) + 10 })
      }
      const spot = spots.sort((a, b) => a.cost - b.cost).find((s) => free({ left: s.x, top: s.y, right: s.x + wide, bottom: s.y + HIGH })) ?? { x: Math.max(PAD, Math.min(width - PAD - wide, anchor.x + 24)), y: anchor.y - 30 }
      taken.push({ left: spot.x, top: spot.y, right: spot.x + wide, bottom: spot.y + HIGH })
      return { label, anchor, wide, x: spot.x, y: spot.y }
    })
  for (const { label, anchor, wide, x, y } of placed) {
    const colour = `#${label.colour.toString(16).padStart(6, '0')}`
    // From the edge of the label nearest what it names.
    const beside = anchor.x < x || anchor.x > x + wide
    const from = beside ? { x: anchor.x < x ? x : x + wide, y: y + HIGH / 2 } : { x: x + wide / 2, y: anchor.y < y ? y : y + HIGH }
    g.strokeStyle = colour
    g.globalAlpha = 0.75
    g.lineWidth = 1
    g.beginPath()
    g.moveTo(from.x, from.y)
    if (beside) g.lineTo(from.x + (anchor.x < x ? -8 : 8), from.y)
    g.lineTo(anchor.x, anchor.y)
    g.stroke()
    g.globalAlpha = 1
    g.fillStyle = colour
    g.beginPath()
    g.arc(anchor.x, anchor.y, 2.5, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = 'rgba(12, 17, 27, 0.86)'
    g.fillRect(x, y, wide, HIGH)
    g.fillStyle = colour
    g.fillRect(anchor.x < x + wide / 2 ? x : x + wide - 2, y, 2, HIGH)
    g.fillStyle = '#e8eef8'
    g.fillText(label.text, x + 9, y + HIGH / 2 + 0.5)
  }
}
