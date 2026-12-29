import { layersOf, type Op } from '@opencalque/core'
import planned from '../../../../extensions/homeos/layers.ops.json'
import { t, tn } from '../i18n'
import { useHomeos } from '../homeos/state'
import { apply, useStore } from '../store'
import { toast, useWindows } from '../windows'

/** Adds the HomeOS planning layers the drawing does not have yet, by name. Nothing is moved onto them. */
export function addPlanningLayers(): void {
  const have = new Set(layersOf(useStore.getState().doc).map((l) => l.name.trim().toLowerCase()))
  const ops = (planned as Extract<Op, { op: 'add_layer' }>[]).filter((op) => !have.has(op.layer.name.toLowerCase()))
  if (!ops.length) return toast(t('The drawing already has the planning layers'))
  if (apply(ops)) toast(tn(ops.length, 'Added {n} layer', 'Added {n} layers'))
}

/** Opens the HomeOS planner on the connection to Home Assistant, which is on its History tab, shown first there. */
export function openHomeAssistant(): void {
  useHomeos.setState({ tab: 'history', assistantFirst: true })
  useWindows.setState({ homeosOpen: true })
}
