import { describe, expect, it } from 'vitest'
import { applyOps, createDocument, type Document, type Op } from '@opencalque/core'
import { standardRegistry } from '@opencalque/warehouse'
import { buildInventory, csvCell, exportCsv, exportJson, matchNetworkDevices, networkMatchOps, normalizeIp, normalizeMac, parseNetworkList, redactDocument, schedule } from '../src/inventory'

const registry = standardRegistry()

const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node } as Op)
const object = (id: string, kind: string, x: number, y: number, props: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
  add({ id, type: 'parametric', parent: 'page_1', kind, x, y, rotation: 0, props, ...more })

/** Four walls round (0,0)-(w,h), inner faces 100 mm in. */
const walls = (parent: string, p: string, w: number, h: number): Op[] =>
  [
    [0, 0, w, 0],
    [w, 0, w, h],
    [w, h, 0, h],
    [0, h, 0, 0],
  ].map(([ax, ay, bx, by], i) => add({ id: `${p}${i}`, type: 'wall', parent, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 200 }))

const SECRET = { haEntity: 'switch.demo', unifiId: 'u-demo-1', ipAddress: '192.0.2.10', macAddress: 'AA-BB-CC-00-00-01', serialNumber: 'SN-DEMO-1', network: 'demo uplink', notes: 'demo note' }

function sample(): Document {
  return applyOps(createDocument('Demo'), [
    ...walls('page_1', 'w', 4000, 3000),
    add({ id: 'room_a', type: 'room', parent: 'page_1', name: 'Study', x: 2000, y: 1500 }),
    object('ap', 'tech.ap', 1000, 1000, { assetId: 'A-1', ...SECRET }, { name: 'Study AP' }),
    // On the inner face of the top wall, turned into the room.
    object('sw', 'elec.switch', 500, 100),
    object('l1', 'elec.light', 1500, 1500),
    object('l2', 'elec.light', 2500, 1500),
    object('out', 'tech.server', 9000, 9000, { assetId: 'a-1', ipAddress: '192.0.2.10', macAddress: 'aabb.cc00.0001', watts: 0, name: '=HYPERLINK("x")' }, { name: '=HYPERLINK("x")' }),
    add({ id: 'k1', type: 'link', parent: 'page_1', from: 'sw', to: 'l1' }),
    add({ id: 'k2', type: 'link', parent: 'page_1', from: 'sw', to: 'l2' }),
    // A component with its own walls and room, placed twice and apart from the page's room.
    add({ id: 'comp', type: 'component', name: 'Pod' }),
    ...walls('comp', 'c', 2000, 2000),
    add({ id: 'room_c', type: 'room', parent: 'comp', name: 'Pod room', x: 1000, y: 1000 }),
    add({ id: 'cap', type: 'parametric', parent: 'comp', kind: 'tech.bulb', x: 500, y: 500, rotation: 0, props: { serialNumber: 'SN-DEMO-2', assetId: 'B-1' } }),
    add({ id: 'i1', type: 'instance', parent: 'page_1', component: 'comp', x: 10000, y: 0, rotation: 90 }),
    add({ id: 'i2', type: 'instance', parent: 'page_1', component: 'comp', x: 20000, y: 0, rotation: 0, flipX: true }),
  ])
}

describe('inventory', () => {
  const inventory = buildInventory(sample(), registry)
  const get = (key: string) => inventory.devices.find((d) => d.key === key)!

  it('finds devices and rooms, in turned and mirrored placements too', () => {
    expect(inventory.devices.map((d) => d.key).sort()).toEqual(['ap', 'i1/cap', 'i2/cap', 'l1', 'l2', 'out', 'sw'])
    expect(get('ap').room?.name).toBe('Study')
    expect(get('sw').room?.name).toBe('Study')
    expect(get('out')).toMatchObject({ room: null, roomStatus: 'none' })
    expect(get('i1/cap').room?.key).toBe('i1/room_c')
    expect(get('i2/cap').room?.key).toBe('i2/room_c')
    expect(get('i1/cap').position.x).toBeCloseTo(9500)
    expect(get('i1/cap').position.y).toBeCloseTo(500)
    expect(get('i2/cap').components).toEqual(['Pod'])
  })

  it('keeps missing data missing and marks defaults', () => {
    expect(get('out').specs).toEqual({})
    expect(get('out').manufacturer).toBeUndefined()
    expect(get('ap').assumed).toContain('protocol')
    expect(get('sw').status).toBeUndefined()
  })

  it('says what controls what', () => {
    expect(inventory.controls.relations.map((r) => [r.from, r.to, r.cardinality, r.medium])).toEqual([
      ['sw', 'l1', 'one-to-many', 'unknown'],
      ['sw', 'l2', 'one-to-many', 'unknown'],
    ])
    expect(inventory.controls.byController).toEqual([{ controller: 'sw', targets: ['l1', 'l2'] }])
  })

  it('warns of duplicates without repeating private values', () => {
    const codes = inventory.warnings.map((w) => w.code)
    expect(codes).toEqual(expect.arrayContaining(['duplicate-asset-id', 'duplicate-ip', 'duplicate-mac', 'no-room']))
    expect(JSON.stringify(inventory.warnings)).not.toMatch(/192\.0\.2|aa:bb/i)
  })

  it('groups', () => {
    expect(schedule(inventory, 'room').map((g) => [g.label, g.count])).toEqual([
      ['Page 1 / Pod room', 1],
      ['Page 1 / Pod room', 1],
      ['Page 1 / Study', 4],
      ['No room', 1],
    ])
    expect(schedule(inventory, 'protocol').at(-1)!.label).toBe('Not set')
    for (const by of ['type', 'power', 'status'] as const) expect(schedule(inventory, by).reduce((n, g) => n + g.count, 0)).toBe(7)
  })

  it('redacts exports by default', () => {
    for (const text of [exportCsv(inventory), exportJson(inventory)]) {
      for (const value of Object.values(SECRET)) expect(text).not.toContain(value)
      expect(text).not.toContain('SN-DEMO-2')
    }
    for (const text of [exportCsv(inventory, { includePrivate: true }), exportJson(inventory, { includePrivate: true })])
      for (const value of Object.values(SECRET)) expect(text).toContain(value)
  })

  it('guards CSV against formulas', () => {
    for (const bad of ['=1+1', '+1', '-1', '@x', '  =1', '\tx', '\r=1', '＝1']) expect(csvCell(bad).startsWith(`"'`)).toBe(true)
    expect(csvCell(-5)).toBe('"-5"')
    expect(csvCell('a"b;=c')).toBe('"a""b;=c"')
    expect(exportCsv(inventory)).toContain(`"'=HYPERLINK(""x"")"`)
  })

  it('redacts the notes of cable runs and of their tests, and nothing else of them', () => {
    const cable = { id: 'C001', type: 'Cat6', notes: 'code 1234', testResult: { result: 'pass', date: '2026-01-02', notes: 'secret' } }
    const base = createDocument()
    const doc = applyOps(base, [{ op: 'add_node', node: { type: 'polyline', id: 'run', parent: 'page_1', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], cable } }])
    const copy = redactDocument(doc).doc.nodes.run
    expect(copy.type === 'polyline' && copy.cable).toEqual({ id: 'C001', type: 'Cat6', testResult: { result: 'pass', date: '2026-01-02' } })
    expect(doc.nodes.run).toHaveProperty('cable.notes', 'code 1234')
  })

  it('redacts a document, components included, without touching the original', () => {
    const doc = sample()
    const { doc: copy, ops } = redactDocument(doc)
    expect(ops.length).toBe(3)
    const text = JSON.stringify(copy)
    for (const value of [...Object.values(SECRET), 'SN-DEMO-2']) expect(text).not.toContain(value)
    expect(copy.nodes.ap).toMatchObject({ props: { assetId: 'A-1' } })
    expect(JSON.stringify(doc)).toContain('SN-DEMO-2')
  })
})

describe('network list', () => {
  it('normalises addresses', () => {
    expect(normalizeMac('AABB.CC00.0001')).toBe('aa:bb:cc:00:00:01')
    expect(normalizeMac('aa:bb-cc:00:00:01')).toBeNull()
    expect(normalizeIp('192.000.002.001')).toBe('192.0.2.1')
    expect(normalizeIp('300.1.1.1')).toBeNull()
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8::1')
    expect(normalizeIp('1:2')).toBeNull()
  })

  it('reads CSV and JSON and says what is wrong', () => {
    const csv = parseNetworkList('Name;MAC Address;IP Address\r\n"Study; AP";aa:bb:cc:00:00:09;nope\n;;\nx;;')
    expect(csv.records).toEqual([{ row: 0, name: 'Study; AP', macAddress: 'aa:bb:cc:00:00:09' }, { row: 1, name: 'x' }])
    expect(csv.errors).toHaveLength(1)
    expect(parseNetworkList('{"data":[{"mac":"aabbcc000001","unifi_id":"z"}]}').records[0]).toEqual({ row: 0, macAddress: 'aa:bb:cc:00:00:01', unifiId: 'z' })
    expect(() => parseNetworkList('{"a":1}')).toThrow()
    expect(() => parseNetworkList('')).toThrow()
  })

  it('writes only confirmed, unambiguous matches', () => {
    const doc = applyOps(createDocument('Demo'), [
      object('ap', 'tech.ap', 0, 0, {}, { name: 'Hall AP' }),
      object('sv', 'tech.server', 0, 0, { macAddress: 'aa:bb:cc:00:00:02', ipAddress: '192.0.2.2' }),
      object('d1', 'tech.nas', 0, 0, {}, { name: 'Twin' }),
      object('d2', 'tech.nas', 0, 0, {}, { name: 'twin' }),
    ])
    const { records } = parseNetworkList(JSON.stringify([{ name: 'hall  ap', mac: 'aa:bb:cc:00:00:03' }, { name: 'whatever', mac: 'aa:bb:cc:00:00:02', ip: '192.0.2.22' }, { name: 'Twin' }, { name: 'Nobody' }]))
    const { matches, unmatchedRows } = matchNetworkDevices(doc, registry, records)
    expect(matches.map((m) => [m.deviceKey, m.by, m.state])).toEqual([
      ['ap', 'name', 'ready'],
      ['sv', 'mac', 'ready'],
      ['d1', 'name', 'ambiguous'],
      ['d2', 'name', 'ambiguous'],
    ])
    expect(unmatchedRows).toEqual([3])
    expect(networkMatchOps(doc, matches, [])).toEqual([])
    const after = applyOps(doc, networkMatchOps(doc, matches, ['0:ap', '1:sv']))
    expect(after.nodes.ap).toMatchObject({ props: { macAddress: 'aa:bb:cc:00:00:03' } })
    expect(after.nodes.sv).toMatchObject({ props: { ipAddress: '192.0.2.2' } })
    expect(applyOps(doc, networkMatchOps(doc, matches, ['1:sv'], { overwrite: true })).nodes.sv).toMatchObject({ props: { ipAddress: '192.0.2.22' } })
    expect(() => networkMatchOps(doc, matches, ['2:d1'])).toThrow(/ambiguous/)
    expect(() => networkMatchOps(after, matches, ['0:ap'])).toThrow(/changed/)
  })

  it('does not write to an object shared by placements', () => {
    const { matches } = matchNetworkDevices(sample(), registry, [{ row: 0, name: 'x', macAddress: 'aa:bb:cc:00:00:01' }])
    expect(matches.map((m) => m.state)).toEqual(['ambiguous', 'ambiguous'])
    const doc = applyOps(sample(), [{ op: 'update_node', id: 'cap', patch: { name: 'Pod lamp' } }])
    expect(matchNetworkDevices(doc, registry, [{ row: 0, name: 'Pod lamp' }]).matches.map((m) => m.state)).toEqual(['shared', 'shared'])
  })
})

describe('review regressions', () => {
  const page = (...ops: Op[]) => applyOps(createDocument('Demo'), ops)
  /** Two rooms side by side, 4000 x 3000 each, sharing the wall at x = 4000. */
  const two = (): Op[] => [
    ...walls('page_1', 'w', 4000, 3000),
    ...walls('page_1', 'v', 4000, 3000).map((op) => {
      const node = (op as unknown as { node: { a: { x: number }; b: { x: number } } & Record<string, unknown> }).node
      return add({ ...node, a: { ...node.a, x: node.a.x + 4000 }, b: { ...node.b, x: node.b.x + 4000 } })
    }),
    add({ id: 'ra', type: 'room', parent: 'page_1', name: 'A', x: 2000, y: 1500 }),
    add({ id: 'rb', type: 'room', parent: 'page_1', name: 'B', x: 6000, y: 1500 }),
  ]

  it('finds the room of an object drawn from its corner by its middle', () => {
    const inventory = buildInventory(
      page(
        ...two(),
        // Backs on the inner faces, pushed into the corner of room A: the insertion point is in the walls.
        object('fridge', 'arch.fridge', 100, 100),
        // Turned half round in the far corner of room B: the insertion point is on two faces.
        object('washer', 'arch.washer', 7900, 2900, {}, { rotation: 180 }),
        // A radiator drawn from its left end, the end in the wall between the rooms.
        object('rad', 'elec.radiator', 3950, 100),
        object('fire', 'arch.fireplace', 5000, 1000),
      ),
      registry,
    )
    expect(Object.fromEntries(inventory.devices.map((d) => [d.key, d.room?.name]))).toEqual({ fridge: 'A', washer: 'B', rad: 'B', fire: 'B' })
  })

  it('takes the smallest of overlapping spaces, levels included', () => {
    const doc = page(
      add({ id: 'lv', type: 'level', parent: 'page_1', name: 'Ground', height: 2700 }),
      ...walls('lv', 'w', 6000, 6000),
      ...walls('lv', 'n', 2000, 2000).map((op) => {
        const node = (op as unknown as { node: { a: { x: number; y: number }; b: { x: number; y: number } } & Record<string, unknown> }).node
        return add({ ...node, a: { x: node.a.x + 1000, y: node.a.y + 1000 }, b: { x: node.b.x + 1000, y: node.b.y + 1000 } })
      }),
      add({ id: 'big', type: 'room', parent: 'lv', name: 'Big', x: 5000, y: 5000 }),
      add({ id: 'small', type: 'room', parent: 'lv', name: 'Small', x: 2000, y: 2000 }),
      add({ id: 'a', type: 'parametric', parent: 'lv', kind: 'tech.hub', x: 2000, y: 2500, rotation: 0, props: {} }),
    )
    expect(buildInventory(doc, registry).devices[0]).toMatchObject({ level: { name: 'Ground' }, room: { name: 'Small' } })
  })

  it('says unnamed for a space closed by a component with no room name', () => {
    const doc = page(add({ id: 'comp', type: 'component', name: 'Shed' }), ...walls('comp', 'c', 2000, 2000), add({ id: 'd', type: 'parametric', parent: 'comp', kind: 'tech.hub', x: 1000, y: 1000, rotation: 0, props: {} }), add({ id: 'i', type: 'instance', parent: 'page_1', component: 'comp', x: 0, y: 0, rotation: 0 }))
    expect(buildInventory(doc, registry).devices[0].roomStatus).toBe('unnamed')
  })

  it('flags what a hidden group holds', () => {
    const doc = page(add({ id: 'g', type: 'group', parent: 'page_1', visible: false }), add({ id: 'a', type: 'parametric', parent: 'g', kind: 'tech.hub', x: 0, y: 0, rotation: 0, props: {} }))
    expect(buildInventory(doc, registry).devices.map((d) => d.hidden)).toEqual([true])
  })

  it('does not call a path wireless when one end says nothing', () => {
    const doc = page(
      object('relay', 'tech.relay', 0, 0),
      object('lamp', 'elec.light', 0, 500),
      object('remote', 'elec.remote', 0, 0),
      object('lamp2', 'elec.light', 0, 900),
      object('contact', 'tech.contact', 0, 0),
      object('siren', 'tech.siren', 0, 0),
      add({ id: 'k1', type: 'link', parent: 'page_1', from: 'relay', to: 'lamp' }),
      add({ id: 'k2', type: 'link', parent: 'page_1', from: 'remote', to: 'lamp2' }),
      add({ id: 'k3', type: 'link', parent: 'page_1', from: 'contact', to: 'siren' }),
      add({ id: 'k4', type: 'link', parent: 'page_1', from: 'remote', to: 'lamp' }),
    )
    const { controls } = buildInventory(doc, registry)
    expect(controls.relations.map((r) => [r.linkId, r.medium, r.assumed, r.cardinality])).toEqual([
      ['k1', 'unknown', false, 'many-to-one'],
      ['k2', 'wireless', false, 'one-to-many'],
      ['k3', 'wireless', true, 'one-to-one'],
      ['k4', 'wireless', false, 'many-to-many'],
    ])
  })

  it('sees one IPv6 address written two ways', () => {
    const doc = page(object('a', 'tech.server', 0, 0, { ipAddress: '2001:db8::1' }), object('b', 'tech.server', 0, 0, { ipAddress: '2001:0DB8:0:0::0001' }))
    expect(buildInventory(doc, registry).warnings.filter((w) => w.code === 'duplicate-ip')).toHaveLength(1)
  })

  it('leaves private fields out of CSV unless the option is exactly true', () => {
    const inventory = buildInventory(page(object('a', 'tech.server', 0, 0, { ipAddress: '192.0.2.9' })), registry)
    const options = { includePrivate: 'false' } as unknown as { includePrivate: boolean }
    expect(exportCsv(inventory, options)).not.toContain('192.0.2.9')
    expect(exportJson(inventory, options)).not.toContain('192.0.2.9')
  })

  it('does not take a row number for a UniFi ID, nor let an empty column hide a full one', () => {
    expect(parseNetworkList('id,name,ip,IP\n7,Hub,192.0.2.7,').records).toEqual([{ row: 0, name: 'Hub', ipAddress: '192.0.2.7' }])
    expect(parseNetworkList('[{"name":"Hub","_id":"0123456789abcdef01234567"}]').records[0].unifiId).toBe('0123456789abcdef01234567')
  })

  it('does not give one MAC address to two objects', () => {
    const doc = page(object('a', 'tech.nas', 0, 0, {}, { name: 'One' }), object('b', 'tech.nas', 0, 0, {}, { name: 'Two' }))
    const { records } = parseNetworkList('name,mac\nOne,aa:bb:cc:00:00:05\nTwo,aa:bb:cc:00:00:05')
    expect(matchNetworkDevices(doc, registry, records).matches.map((m) => m.state)).toEqual(['ambiguous', 'ambiguous'])
  })

  it('refuses a proposal once the object it was told by has changed', () => {
    const doc = page(object('a', 'tech.nas', 0, 0, { macAddress: 'aa:bb:cc:00:00:06' }, { name: 'One' }))
    const { matches } = matchNetworkDevices(doc, registry, [{ row: 0, macAddress: 'aa:bb:cc:00:00:06', ipAddress: '192.0.2.6' }])
    const moved = applyOps(doc, [{ op: 'update_node', id: 'a', patch: { props: { macAddress: 'aa:bb:cc:00:00:07' } } }])
    expect(() => networkMatchOps(moved, matches, ['0:a'])).toThrow(/changed/)
  })
})

describe('review coverage', () => {
  it('lists idle controllers and unswitched lights, name conflicts, and cleans saved settings', () => {
    const doc = applyOps(createDocument('Demo'), [
      object('sw', 'elec.switch', 0, 0),
      object('lamp', 'elec.light', 0, 0),
      object('nas', 'tech.nas', 0, 0, { macAddress: 'aa:bb:cc:00:00:08' }, { name: 'Box' }),
      { op: 'add_preset', preset: { id: 'p', name: 'AP', of: 'tech.ap', props: { notes: 'demo note', model: 'M' } } },
    ])
    const { controls } = buildInventory(doc, registry)
    expect([controls.idle, controls.uncontrolled]).toEqual([['sw'], ['lamp']])
    expect(matchNetworkDevices(doc, registry, [{ row: 0, name: 'box', macAddress: 'aa:bb:cc:00:00:09' }]).matches[0].state).toBe('conflict')
    expect(redactDocument(doc).doc.presets!.p.props).toEqual({ model: 'M' })
  })
})
