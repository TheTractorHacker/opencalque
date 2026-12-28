import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyOps, buildScene, createDocument, parseDocument, quantities, quantitiesCsv, toSVG, variantKey, variantsOf, type Document, type NodeOf, type Op } from '@opencalque/core'
import { build, DEVICES, OUTPUT } from '../../../extensions/homeos/build'
import { LANGUAGES, SAME } from '../../../extensions/homeos/translations'
import { PRIVATE_KEYS, redact } from '../../../extensions/homeos/redact'
import layers from '../../../extensions/homeos/layers.ops.json'
import { standardRegistry } from '../src'

const written = JSON.parse(readFileSync(OUTPUT, 'utf8'))
const withSymbols = () => standardRegistry()

const place = (kind: string, id: string, props: Record<string, unknown> = {}, x = 0): Op => ({ op: 'add_node', node: { id, type: 'parametric', parent: 'page_1', kind, props, x, y: 0 } })
const drawing = (...ops: Op[]): Document => applyOps(createDocument(), ops)
const objects = (doc: Document) => Object.values(doc.nodes).filter((node): node is NodeOf<'parametric'> => node.type === 'parametric')
const SECRET = { ipAddress: '10.9.8.7', macAddress: 'aa:bb:cc:dd:ee:ff', serialNumber: 'SN-SECRET', haEntity: 'camera.secret', unifiId: 'unifi-secret', network: 'secret-vlan', notes: 'secret note' }

describe('the HomeOS technology symbols', () => {
  it('are as build.ts writes them', () => {
    expect(written).toEqual(JSON.parse(JSON.stringify(build())))
  })

  it('ship with the app, with kinds and names of their own', () => {
    const shipped = standardRegistry().parametric
    for (const device of DEVICES) expect(shipped.has(device.kind), device.kind).toBe(true)
    const labels = [...shipped.values()].map((kind) => kind.label.toLowerCase())
    expect(DEVICES.filter((device) => labels.filter((label) => label === device.label.toLowerCase()).length > 1)).toEqual([])
    expect(new Set(DEVICES.map((device) => device.kind)).size).toBe(DEVICES.length)
  })

  it('say every label, category, keyword and choice in every language of the app', () => {
    const texts = written.objects.flatMap((o: { label: string; category: string; keywords: string; params: { label: string; options?: string[] }[] }) => [o.label, o.category, o.keywords, ...o.params.flatMap((p) => [p.label, ...(p.options ?? [])])])
    expect(Object.keys(written.translations).sort()).toEqual([...LANGUAGES].sort())
    for (const language of LANGUAGES) expect(texts.filter((text: string) => !SAME.includes(text) && !written.translations[language][text])).toEqual([])
  })

  it('draws each on the plan, in elevation and in 3D, with numbers only', () => {
    const registry = withSymbols()
    for (const { kind } of DEVICES) {
      const def = registry.parametric.get(kind)!
      const props = registry.resolveProps(def, {})
      const views = [def.build(props, {}), def.front?.(props) ?? [], def.side?.(props) ?? [], def.back?.(props) ?? []]
      expect(views[0].length, kind).toBeGreaterThan(0)
      expect(JSON.stringify(views), kind).not.toMatch(/null|undefined/)
      expect(def.solids!(props, {}).length, kind).toBeGreaterThan(0)
    }
  })

  it('leaves what says which device it is out of the model, so it is in no name or table', () => {
    const registry = withSymbols()
    const doc = drawing(place('tech.camera.fixed', 'a', { assetId: 'CAM-1', ...SECRET }), place('tech.camera.fixed', 'b', { assetId: 'CAM-2' }, 2000))
    const [a, b] = objects(doc)
    expect(variantKey(a, registry)).toBe(variantKey(b, registry))
    expect(variantsOf([a, b], registry)).toMatchObject([{ count: 2 }])
    const csv = quantitiesCsv(quantities(doc, 'page_1', registry))
    const svg = toSVG(doc, 'page_1', registry)
    for (const secret of Object.values(SECRET)) expect(csv + svg).not.toContain(secret)
  })

  it('still tells models apart by manufacturer and model', () => {
    const registry = withSymbols()
    const doc = drawing(place('tech.ap', 'a', { model: 'U6' }), place('tech.ap', 'b', { model: 'U7' }, 2000))
    expect(variantsOf(objects(doc), registry)).toHaveLength(2)
  })

  it('empties the private fields in a client copy and keeps the rest', () => {
    const doc = drawing(place('tech.camera.dome', 'a', { assetId: 'CAM-1', model: 'G5', ...SECRET }), place('arch.door', 'door', { width: 900 }))
    const copy = JSON.stringify(redact(doc))
    for (const secret of Object.values(SECRET)) expect(copy).not.toContain(secret)
    expect(copy).toContain('CAM-1')
    expect(copy).toContain('G5')
    expect(redact(doc).nodes.door).toEqual(doc.nodes.door)
    expect(PRIVATE_KEYS.every((key) => key in (doc.nodes.a as NodeOf<'parametric'>).props)).toBe(true)
    expect(() => parseDocument(JSON.parse(copy))).not.toThrow()
  })

  it('keeps every device field through a save opened without the extension', () => {
    const doc = drawing(place('tech.switch', 'a', { ports: 8, assetId: 'SW-1', ...SECRET }))
    const reopened = parseDocument(JSON.parse(JSON.stringify(doc)))
    expect(reopened.nodes).toEqual(doc.nodes)
    expect(() => buildScene(reopened, 'page_1', standardRegistry())).not.toThrow()
  })
})

describe('drawings made before the symbols', () => {
  const folders = ['../../core/test/fixtures/drawings', '../../../examples']
  const files = folders.flatMap((folder) => readdirSync(join(import.meta.dirname, folder)).filter((file) => /\.(opencalque|opencad|json)$/.test(file) && !file.endsWith('.ops.json')).map((file) => join(import.meta.dirname, folder, file)))

  it.each(files)('%s takes the layers without losing anything', (file) => {
    const doc = parseDocument(JSON.parse(readFileSync(file, 'utf8')))
    const layered = applyOps(doc, layers as Op[])
    expect(layered.nodes).toEqual(doc.nodes)
    expect(Object.keys(layered.layers)).toHaveLength(Object.keys(doc.layers).length + layers.length)
  })
})
