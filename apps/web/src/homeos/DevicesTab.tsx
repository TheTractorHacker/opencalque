import { useMemo, useState } from 'react'
import { serializeDocument } from '@opencalque/core'
import { buildInventory, exportCsv, exportJson, redactDocument, schedule, type InventoryDevice, type ScheduleBy } from '@opencalque/homeos/inventory'
import { registry } from '../extensions'
import { msg, t, tn } from '../i18n'
import { useStore } from '../store'
import { fileStem, saveFile } from './files'
import { Choice, Section, Table } from './parts'

const WARNINGS: Record<string, string> = {
  'duplicate-asset-id': msg('Two devices have the same asset ID'),
  'duplicate-ip': msg('Two devices have the same IP address'),
  'duplicate-mac': msg('Two devices have the same MAC address'),
  'invalid-ip': msg('An IP address is not written correctly'),
  'invalid-mac': msg('A MAC address is not written correctly'),
  'no-room': msg('A device is in no room'),
  truncated: msg('The drawing has too many objects: the list is cut short'),
}
const MEDIA: Record<string, string> = { wired: msg('Wired'), wireless: msg('Wireless'), mixed: msg('Mixed'), unknown: msg('Unknown') }

export function DevicesTab() {
  const doc = useStore((s) => s.doc)
  const [by, setBy] = useState<ScheduleBy>('room')
  const [includePrivate, setIncludePrivate] = useState(false)
  const inventory = useMemo(() => buildInventory(doc, registry), [doc])
  const groups = useMemo(() => schedule(inventory, by), [inventory, by])
  const byKey = new Map(inventory.devices.map((d) => [d.key, d]))
  const said = (value: string | undefined, d: InventoryDevice, field: string) => (value === undefined ? '—' : t(value) + (d.assumed.includes(field) ? ' *' : ''))
  const name = (d: InventoryDevice) => d.name || d.assetId || t(d.kindLabel)
  const keyName = (key: string) => {
    const d = byKey.get(key)
    return d ? [name(d), d.room?.name].filter(Boolean).join(', ') : key
  }
  const groupLabel = (label: string) => (by === 'room' ? (label === 'No room' ? t('No room') : label) : label === 'Not set' ? t('Not set') : t(label))
  const stem = fileStem(doc.name)

  return (
    <>
      <Section
        title={tn(inventory.devices.length, '{n} device', '{n} devices')}
        hint={t('* The value is the usual one for this kind of device, not something written in the drawing.')}
        actions={
          <>
            <button className="pill" disabled={!inventory.devices.length} onClick={() => saveFile(exportCsv(inventory, { includePrivate }), `${stem}-devices.csv`)}>
              {t('Export CSV…')}
            </button>
            <button className="pill" disabled={!inventory.devices.length} onClick={() => saveFile(exportJson(inventory, { includePrivate }), `${stem}-devices.json`)}>
              {t('Export JSON…')}
            </button>
          </>
        }
      >
        <label className="homeos-check">
          <input type="checkbox" checked={includePrivate} onChange={(e) => setIncludePrivate(e.target.checked)} />
          {t('Include private fields in exports (IP and MAC addresses, serial numbers, Home Assistant and UniFi IDs, uplinks, notes)')}
        </label>
        {inventory.devices.length === 0 ? (
          <p className="homeos-empty">{t('No devices are placed yet. Add them from the object library in the toolbar.')}</p>
        ) : (
          <>
            <Choice
              label={t('Group by')}
              value={by}
              onChange={(v) => setBy(v as ScheduleBy)}
              options={[
                { value: 'room', label: t('Room') },
                { value: 'type', label: t('Device type') },
                { value: 'protocol', label: t('Protocol') },
                { value: 'status', label: t('Status') },
              ]}
            />
            {groups.map((group) => (
              <div key={group.key}>
                <h4>
                  {groupLabel(group.label)} <span className="faint">({group.count})</span>
                </h4>
                <Table
                  label={groupLabel(group.label)}
                  head={[t('Device'), t('Device type'), t('Room'), t('Protocol'), t('Power'), t('Status'), t('Manufacturer and model')]}
                  rows={group.devices.map((d) => [name(d), t(d.kindLabel), d.room?.name || (d.room ? t('Unnamed room') : '—'), said(d.protocol, d, 'protocol'), said(d.power, d, 'power'), said(d.status, d, 'status'), [d.manufacturer, d.model].filter(Boolean).join(' ') || '—'])}
                />
              </div>
            ))}
          </>
        )}
      </Section>
      <Section title={t('What controls what')}>
        {inventory.controls.relations.length === 0 ? (
          <p className="hint">{t('No control links are drawn. Use Object › {command}, then click a switch and a light.', { command: t('Connect switches to lights') })}</p>
        ) : (
          <Table label={t('What controls what')} head={[t('Controls'), t('Controlled'), t('Connection')]} rows={inventory.controls.relations.map((r) => [keyName(r.from), keyName(r.to), t(MEDIA[r.medium]) + (r.assumed ? ' *' : '')])} />
        )}
      </Section>
      {inventory.warnings.length > 0 && (
        <Section title={tn(inventory.warnings.length, '{n} warning', '{n} warnings')}>
          <ul className="homeos-list">
            {inventory.warnings.map((w, i) => (
              <li key={i}>
                {t(WARNINGS[w.code] ?? w.code)}
                <span className="faint"> {w.devices.map(keyName).join('; ')}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section
        title={t('Copy for a client')}
        hint={t('Saves another file of this drawing with the private fields emptied, and the notes of cable runs. Your drawing is not changed. Names, texts, tables and pictures are not looked at: check them yourself.')}
        actions={
          <button className="pill" onClick={() => saveFile(serializeDocument(redactDocument(doc).doc), `${stem}-client.opencalque`)}>
            {t('Save a client copy…')}
          </button>
        }
      >
        {null}
      </Section>
    </>
  )
}
