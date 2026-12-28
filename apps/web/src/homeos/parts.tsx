import { useEffect, useState, type ReactNode } from 'react'
import { Select, type SelectItem } from '../Select'
import { usePrefs } from '../prefs'
import { formatLength, parseLength, parseNumber } from '../units'

/* The small pieces every tab of the HomeOS window is made of. */

export function Section(props: { title: string; hint?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="homeos-head">
        <h3>{props.title}</h3>
        {props.actions && <div className="homeos-actions">{props.actions}</div>}
      </div>
      {props.hint && <p className="hint">{props.hint}</p>}
      {props.children}
    </section>
  )
}

export function Table(props: { label: string; head: ReactNode[]; rows: ReactNode[][]; numeric?: number[] }) {
  const align = (i: number) => (props.numeric?.includes(i) ? 'number' : undefined)
  return (
    <div className="homeos-table">
      <table aria-label={props.label}>
        <thead>
          <tr>
            {props.head.map((cell, i) => (
              <th key={i} className={align(i)}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className={align(j)}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Choice(props: { label: string; value: string; options: SelectItem[]; onChange: (value: string) => void; placeholder?: string; search?: string }) {
  return (
    <label className="pref-field">
      <span>{props.label}</span>
      <Select aria-label={props.label} value={props.value} options={props.options} onChange={props.onChange} placeholder={props.placeholder} search={props.search} />
    </label>
  )
}

export function TextInput(props: { label: string; value: string; onChange: (value: string) => void; placeholder?: string }) {
  return (
    <label className="pref-field">
      <span>{props.label}</span>
      <input aria-label={props.label} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
    </label>
  )
}

/** A number typed, taken on Enter or when left; empty is no value. What is not a number is put back. */
export function NumberInput(props: { label: string; value: number | undefined; onChange: (value: number | undefined) => void; placeholder?: string; bare?: boolean }) {
  const shown = props.value === undefined ? '' : String(props.value)
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const take = () => {
    if (text.trim() === '') return props.value === undefined ? undefined : props.onChange(undefined)
    const value = parseNumber(text)
    if (value === null || !Number.isFinite(value)) return setText(shown)
    if (value !== props.value) props.onChange(value)
  }
  const input = <input aria-label={props.label} inputMode="decimal" value={text} placeholder={props.placeholder} onChange={(e) => setText(e.target.value)} onBlur={take} onKeyDown={(e) => e.key === 'Enter' && take()} />
  if (props.bare) return input
  return (
    <label className="pref-field">
      <span>{props.label}</span>
      {input}
    </label>
  )
}

/** A length in millimetres, typed and shown in the user's unit; empty is no value, and what is not a length is put back. */
export function LengthInput(props: { label: string; value: number | undefined; onChange: (value: number | undefined) => void; placeholder?: string }) {
  usePrefs((p) => p.unit)
  const shown = props.value === undefined ? '' : formatLength(props.value)
  const [text, setText] = useState(shown)
  useEffect(() => setText(shown), [shown])
  const take = () => {
    if (text === shown) return
    if (text.trim() === '') return props.onChange(undefined)
    // The unit written after the number in the field may be left or typed again.
    const value = parseLength(text.trim().replace(/\s*(mm|cm|m|ft|in)$/, ''))
    if (value === null || !Number.isFinite(value)) return setText(shown)
    props.onChange(value)
  }
  return (
    <label className="pref-field">
      <span>{props.label}</span>
      <input aria-label={props.label} value={text} placeholder={props.placeholder} onChange={(e) => setText(e.target.value)} onBlur={take} onKeyDown={(e) => e.key === 'Enter' && take()} />
    </label>
  )
}
