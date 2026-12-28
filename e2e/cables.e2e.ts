import { expect, test, type Page } from '@playwright/test'
import { building } from './build'
import { canvas, choose, drawingOnScreen, failOnErrors, objectRows, openEditor, pickIn, startWith } from './support'

/* The Cable run tool: drawn from a device to a device or to a free end, and edited in Properties. */

failOnErrors()

/** A room with a patch panel, a camera and a hub, on the HomeOS network layer. */
function plan(): string {
  const d = building()
  d.layers.layer_net = { id: 'layer_net', name: 'Network & Ethernet', order: 'a1' }
  d.box(0, 0, 8000, 6000)
  d.node('parametric', { id: 'panel', kind: 'tech.patchpanel', x: 1500, y: 1500, rotation: 0, props: {} })
  d.node('parametric', { id: 'camera', kind: 'tech.camera.dome', x: 6500, y: 4500, rotation: 0, props: {} })
  d.node('parametric', { id: 'hub', kind: 'tech.hub', x: 6500, y: 1500, rotation: 0, props: {} })
  return d.json()
}

async function open(page: Page, prefs: Record<string, unknown> = {}) {
  await page.addInitScript(() => localStorage.setItem('opencalque.debug', '1'))
  await startWith(page, prefs)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'plan.opencalque', plan())
  await expect(objectRows(page).first()).toBeVisible()
  await page.keyboard.press('Shift+1')
  const read = await drawingOnScreen(page)
  // The status bar, which it reads, writes feet where the unit is feet.
  const per = prefs.unit === 'ft' ? 304.8 : 1
  const at = (x: number, y: number) => read(x / per, y / per)
  return {
    click: (x: number, y: number) => page.mouse.click(...at(x, y)),
    move: (x: number, y: number) => page.mouse.move(...at(x, y)),
  }
}

const panel = (page: Page) => page.locator('[data-panel="properties"]')
const field = (page: Page, label: string) => panel(page).getByLabel(label, { exact: true })

test('draws a run from a device to a device, and Properties edits it', async ({ page }) => {
  const { click, move } = await open(page)
  await page.keyboard.press('n')
  await move(1500, 1500)
  await click(1500, 1500)
  await click(1500, 3000)
  await move(6500, 4500)
  await page.screenshot({ path: test.info().outputPath('drawing.png') })
  await click(6500, 4500)
  await expect(panel(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  // The run's upright stretch picks it.
  await click(1500, 2300)
  await expect(field(page, 'Cable ID')).toHaveValue('C001')
  await expect(panel(page).getByRole('combobox', { name: 'To' })).toContainText('Camera, dome')
  await expect(panel(page).getByRole('combobox', { name: 'From' })).toContainText('Patch panel')
  await panel(page).getByLabel('Service loop').fill('1000')
  await panel(page).getByLabel('Service loop').press('Enter')
  await panel(page).getByLabel('Waste').fill('10')
  await panel(page).getByLabel('Waste').press('Enter')
  await panel(page).getByRole('button', { name: 'Add a drop' }).click()
  await field(page, 'Port').first().fill('99')
  await field(page, 'Port').first().press('Enter')
  await expect(panel(page)).toContainText('has no port 99')
  await expect(panel(page)).toContainText(/To buy\s*\d+ mm/)
  await page.screenshot({ path: test.info().outputPath('properties.png') })
  await pickIn(page, panel(page).getByRole('combobox', { name: 'Cable type' }), 'Optical fibre')
  await expect(field(page, 'Cable ID')).toHaveValue('C001')
})

test('Escape gives a run up, Enter ends it with a free end', async ({ page }) => {
  const { click, move } = await open(page, { unit: 'ft' })
  await page.keyboard.press('n')
  await click(1500, 1500)
  await click(3500, 1500)
  await page.keyboard.press('Escape')
  await click(6500, 1500)
  await click(4000, 1500)
  await click(4000, 3500)
  await move(3000, 3500)
  await page.screenshot({ path: test.info().outputPath('before-enter.png') })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await click(4000, 2500)
  // Only the second run was made, from the hub to nowhere.
  await expect(field(page, 'Cable ID')).toHaveValue('C001')
  await expect(panel(page).getByRole('combobox', { name: 'To' })).toContainText('Not connected')
  await expect(panel(page)).toContainText('Its end is not connected.')
  await expect(panel(page)).toContainText(/Routed\s*at least 14.764 ft/)
  await page.screenshot({ path: test.info().outputPath('feet.png') })
})

test('a camera from the library lands where it is clicked, its view cone aside', async ({ page }) => {
  const { click } = await open(page)
  await page.locator('.toolbar button[title^="Object library"]').click()
  await page.getByPlaceholder(/Search/).last().fill('camera')
  await page.locator('.dialog').getByText('Camera, dome', { exact: true }).click()
  await click(3000, 3000)
  await page.keyboard.press('Escape')
  const saved = await page.evaluate(() => Object.values((window as any).opencalque.drawing().nodes).filter((n: any) => n.kind === 'tech.camera.dome').map((n: any) => [n.x, n.y]))
  expect(saved).toHaveLength(2)
  // Both the one the plan had and the new one, which is under the pointer to within a grid step.
  expect(Math.hypot(saved[1][0] - 3000, saved[1][1] - 3000)).toBeLessThan(150)
})
