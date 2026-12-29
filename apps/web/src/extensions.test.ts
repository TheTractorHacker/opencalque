import { expect, test } from 'vitest'
import { addedExtension, loadExtensions, registry } from './extensions'
import { setPrefs } from './prefs'

const extension = (id: string, kind: string) => ({ format: 'opencalque-extension', formatVersion: 1, id, name: id, version: '1', objects: [{ kind, label: 'Thing', params: [], draw: [{ path: [[0, 0], [10, 0]] }] }] })

test('an added extension cannot take the place of an object that ships, installed now or before', () => {
  expect(() => addedExtension(extension('someone.doors', 'arch.door'))).toThrow(/arch\.door/)
  expect(() => addedExtension(extension('someone.own', 'someone.thing'))).not.toThrow()

  loadExtensions()
  const door = registry.parametric.get('arch.door')!.params.length
  setPrefs({ extensions: { disabled: [], installed: { 'someone.doors': extension('someone.doors', 'arch.door') as never, 'someone.own': extension('someone.own', 'someone.thing') as never } } })
  loadExtensions()
  expect(registry.parametric.get('arch.door')!.params.length).toBe(door)
  expect(registry.parametric.has('someone.thing')).toBe(true)
})

test('one installed before keeps the objects that clash with none', () => {
  const both = extension('someone.both', 'arch.door')
  both.objects.push({ ...both.objects[0]!, kind: 'someone.other' })
  setPrefs({ extensions: { disabled: [], installed: { 'someone.both': both as never } } })
  loadExtensions()
  expect(registry.parametric.has('someone.other')).toBe(true)
  expect(registry.parametric.get('arch.door')!.params.length).toBeGreaterThan(0)
})
