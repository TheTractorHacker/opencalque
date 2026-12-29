import type { ReactNode } from 'react'

/* The small controls of the flow window. */

export function Fold(props: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="flow-section" open={props.open}>
      <summary>{props.title}</summary>
      <div>{props.children}</div>
    </details>
  )
}

export function Slider(props: { label: string; value: number; min: number; max: number; step: number; shown: string; onChange: (value: number) => void; disabled?: boolean }) {
  return (
    <label className="pref-field flow-slider">
      <span>{props.label}</span>
      <input type="range" aria-label={props.label} min={props.min} max={props.max} step={props.step} value={props.value} disabled={props.disabled} onChange={(e) => props.onChange(Number(e.target.value))} />
      <output>{props.shown}</output>
    </label>
  )
}

export function Check(props: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <label className={`flow-check${props.disabled ? ' off' : ''}`} title={props.title}>
      <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  )
}
