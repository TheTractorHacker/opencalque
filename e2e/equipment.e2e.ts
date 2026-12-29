import { expect, test, type Page } from '@playwright/test'
import { building } from './build'
import { choose, drawingOnScreen, failOnErrors, objectRows, openEditor, pickIn, recordSaves, startWith } from './support'

/*
 * Equipment as it is worked with: a rack filled from Properties and moved with what is in it, a
 * device dragged onto it, and a window air conditioner put into a window, turned over and its
 * louvres set. What is checked is the drawing saved.
 */

failOnErrors()

function plan(): string {
  const d = building()
  d.box(0, 0, 6000, 4000)
  d.room('Office', 3000, 2000)
  d.node('parametric', { id: 'win', kind: 'arch.window', props: { width: 1200, height: 1200, sillHeight: 900 }, x: 1200, y: 0, rotation: 0 })
  d.node('parametric', { id: 'rack', kind: 'tech.rack', props: {}, x: 4500, y: 2500 })
  d.node('parametric', { id: 'loose', kind: 'tech.switch', props: {}, x: 1500, y: 2800 })
  d.node('parametric', { id: 'ac', kind: 'tech.windowac', props: {}, x: 1500, y: 3500 })
  return d.json()
}

type Node = { id: string; kind?: string; x: number; y: number; z?: number; rotation?: number; props: Record<string, unknown> }

/** The nodes of the drawing as it would be saved now. */
async function saved(page: Page): Promise<Node[]> {
  const count = () => page.evaluate(() => (window as unknown as { saves: string[] }).saves.length)
  const before = await count()
  await page.keyboard.press('Control+s')
  await expect.poll(count).toBe(before + 1)
  const text = await page.evaluate(() => (window as unknown as { saves: string[] }).saves.at(-1)!)
  return Object.values(JSON.parse(text).nodes)
}

async function open(page: Page) {
  await recordSaves(page)
  await startWith(page)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'rack.opencalque', plan())
  await expect(objectRows(page).first()).toBeVisible()
  return drawingOnScreen(page)
}

const properties = (page: Page) => page.locator('[data-panel="properties"]')
const select = async (page: Page, name: string) => {
  const field = properties(page).getByRole('combobox', { name, exact: true })
  // A list closes when what is under it scrolls: the field is brought into view first.
  await field.scrollIntoViewIfNeeded()
  await page.waitForTimeout(100)
  return field
}

const drag = async (page: Page, from: [number, number], to: [number, number]) => {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 5 })
  await page.mouse.up()
}

test('a rack is filled from Properties, takes what is dragged onto it, and moves with it', async ({ page }) => {
  const at = await open(page)
  await page.mouse.click(...at(4500, 2500))
  await pickIn(page, await select(page, 'Add equipment to the rack'), 'Server (2 U)')
  await pickIn(page, await select(page, 'Add equipment to the rack'), 'UPS (2 U)')
  const front = properties(page).getByRole('list', { name: 'Rack front view' })
  await expect(front.getByRole('listitem')).toHaveCount(2)
  await expect(front.locator('[data-rack-item="tech.server"]')).toHaveAttribute('data-rack-u', '1')
  await expect(front.locator('[data-rack-item="tech.ups"]')).toHaveAttribute('data-rack-u', '3')
  // Down is taken by the server, up is free.
  const ups = front.locator('[data-rack-item="tech.ups"]')
  await expect(ups.getByRole('button', { name: 'Move down' })).toBeDisabled()
  await ups.getByRole('button', { name: 'Move up' }).click()
  await expect(ups).toHaveAttribute('data-rack-u', '4')

  await drag(page, at(1500, 2800), at(4500, 2500))
  let nodes = await saved(page)
  const loose = nodes.find((n) => n.id === 'loose')!
  expect(loose.props.rackU).toBeGreaterThanOrEqual(1)
  expect(Math.abs(loose.x - 4500)).toBeLessThan(1)

  // A click on the rack, where its devices are, takes the rack; dragged, it takes them along.
  await page.keyboard.press('Escape')
  await page.mouse.click(...at(4500, 2500))
  await expect(front.getByRole('listitem')).toHaveCount(3)
  await drag(page, at(4500, 2500), at(3500, 2000))
  nodes = await saved(page)
  const rack = nodes.find((n) => n.id === 'rack')!
  expect(rack.x).toBeLessThan(4000)
  for (const device of nodes.filter((n) => Number(n.props?.rackU) >= 1)) expect(Math.abs(device.x - rack.x)).toBeLessThan(1)
})

test('a window unit goes into a window facing indoors, turns over, and its louvres are set', async ({ page }) => {
  const at = await open(page)
  await page.mouse.click(...at(1500, 3500))
  await pickIn(page, await select(page, 'Put in window'), 'Window 1')
  await expect(properties(page).getByText('Front indoors')).toBeVisible()
  let ac = (await saved(page)).find((n) => n.id === 'ac')!
  expect(ac.z).toBeGreaterThan(900)
  expect(ac.y).toBeCloseTo(100)

  await properties(page).getByRole('button', { name: 'Turn around' }).click()
  await expect(properties(page).getByText('Front outdoors')).toBeVisible()
  await page.keyboard.press('Shift+Space')
  await expect(properties(page).getByText('Front indoors')).toBeVisible()

  const louvres = properties(page).getByRole('slider', { name: 'Louvres up or down' })
  await louvres.fill('35')
  ac = (await saved(page)).find((n) => n.id === 'ac')!
  expect(ac.props.louverUp).toBe(35)
})

test('the flow window reads the server exhaust and where the window unit blows', async ({ page }) => {
  const d = building()
  d.box(0, 0, 5000, 4000)
  d.room('Office', 1500, 2000)
  d.node('parametric', { id: 'win', kind: 'arch.window', props: { width: 1200, height: 1200, sillHeight: 900 }, x: 1600, y: 0, rotation: 0 })
  d.node('parametric', { id: 'ac', kind: 'tech.windowac', name: 'Window unit', props: { louverUp: 40, louverSide: -35 }, x: 2200, y: 100, z: 1100 })
  d.node('parametric', { id: 'rack', kind: 'tech.rack', props: {}, x: 3500, y: 2500 })
  d.node('parametric', { id: 'server', kind: 'tech.server', name: 'Lab server', props: { rackU: 3, watts: 350 }, x: 3500, y: 2500 })
  await startWith(page)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'flow.opencalque', d.json())
  await expect(objectRows(page).first()).toBeVisible()
  await page.locator('.menubar-item', { hasText: /^HomeOS$/ }).click()
  await page.getByRole('menuitem', { name: 'Flow simulation' }).click()
  const flow = page.locator('.dialog.flow')
  await flow.getByText('Read from the drawing', { exact: true }).click()
  await expect(flow).toContainText('Lab server: 350 W of heat')
  await expect(flow).toContainText('in at its front, out at its back')
  await expect(flow).toContainText('40 degrees above level and 35 to its -X side')
  await expect(flow).toContainText('Window unit: its condenser heat goes outdoors, through the wall')
})

test('equipment is picked from the palette and placed click after click, the window unit on its sill', async ({ page }) => {
  // Wide enough for the palette's column and a drawing beside it.
  await page.setViewportSize({ width: 1600, height: 900 })
  await open(page)
  await page.locator('.equipment-show').click()
  const palette = page.locator('.equipment-palette')
  // The palette takes a column beside the drawing: where things are is read with it open.
  const at = await drawingOnScreen(page)
  const cards = (name: string) => palette.getByRole('button', { name, exact: true }).last()
  await cards('Wireless access point').click()
  await page.mouse.click(...at(4000, 1200))
  await page.mouse.click(...at(5000, 1200))
  await page.keyboard.press('Escape')
  // Found by its name and taken with Enter.
  await palette.getByRole('button', { name: 'Search the equipment' }).click()
  await palette.getByRole('searchbox').fill('window air')
  await page.keyboard.press('Enter')
  await page.mouse.click(...at(1400, 100))
  await page.keyboard.press('Escape')
  // Put away and opened again, it remembers what was taken.
  await palette.getByRole('button', { name: 'Hide the equipment palette' }).click()
  await page.locator('.equipment-show').click()
  await expect(palette.getByRole('region', { name: 'Recent' }).getByRole('button')).toHaveCount(2)
  const nodes = await saved(page)
  expect(nodes.filter((n) => n.kind === 'tech.ap')).toHaveLength(2)
  const units = nodes.filter((n) => n.kind === 'tech.windowac' && n.id !== 'ac')
  expect(units).toHaveLength(1)
  // On the sill of the window, 900 high.
  expect(units[0].z).toBe(1100)
})

test('Home Assistant has a menu item of its own', async ({ page }) => {
  await open(page)
  await page.locator('.menubar-item', { hasText: /^HomeOS$/ }).click()
  await page.getByRole('menuitem', { name: 'Home Assistant settings' }).click()
  await expect(page.getByRole('dialog').getByRole('heading').filter({ hasText: /^Home Assistant$/ })).toBeVisible()
})

test('the palette takes a column of its own, a filled rack is duplicated beside itself, and an old window unit is put on its sill', async ({ page }) => {
  const d = building()
  d.box(0, 0, 6000, 4000)
  d.room('Office', 3000, 2000)
  d.node('parametric', { id: 'win', kind: 'arch.window', props: { width: 750, height: 1200, sillHeight: 800 }, x: 1000, y: 0, rotation: 0 })
  d.node('parametric', { id: 'rack', kind: 'tech.rack', props: {}, x: 3000, y: 2500 })
  d.node('parametric', { id: 'server', kind: 'tech.server', props: { rackU: 1 }, x: 3000, y: 2500, z: 83 })
  // As drawn before units were seated: in the window, at no height of its own.
  d.node('parametric', { id: 'old', kind: 'tech.windowac', props: {}, x: 1375, y: 100 })
  // Wide enough for the palette's column and a drawing beside it.
  await page.setViewportSize({ width: 1600, height: 900 })
  await recordSaves(page)
  await startWith(page)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'rack.opencalque', d.json())
  await expect(objectRows(page).first()).toBeVisible()

  await page.locator('.equipment-show').click()
  const palette = (await page.locator('.equipment-palette').boundingBox())!
  const canvas = page.locator('canvas.canvas')
  await expect.poll(async () => (await canvas.boundingBox())!.x).toBeGreaterThanOrEqual(palette.x + palette.width - 1)
  const at = await drawingOnScreen(page)

  await page.mouse.click(...at(1375, 100))
  await properties(page).getByRole('button', { name: 'Sit on the sill' }).click()
  expect((await saved(page)).find((n) => n.id === 'old')!.z).toBe(1000)

  await page.mouse.click(...at(3000, 2500))
  // The rack's front is at the top of Properties, its first units in view.
  await expect(properties(page).locator('[data-rack-item="tech.server"]')).toBeInViewport()
  await page.keyboard.press('Control+d')
  const nodes = await saved(page)
  const racks = nodes.filter((n) => n.kind === 'tech.rack')
  const servers = nodes.filter((n) => n.kind === 'tech.server')
  expect(racks).toHaveLength(2)
  expect(Math.abs(racks[0].x - racks[1].x)).toBeGreaterThanOrEqual(600)
  expect(servers.map((n) => [n.props.rackU, n.x]).sort()).toEqual(racks.map((n) => [1, n.x]).sort())
})
