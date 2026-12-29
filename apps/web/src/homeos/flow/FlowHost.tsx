import { lazy, Suspense } from 'react'
import { useWindows } from '../../windows'

/* The flow window is loaded when first opened: it carries three.js and the solver, which the editor does without. */
const FlowWindow = lazy(() => import('./FlowWindow'))

export function FlowHost() {
  const open = useWindows((s) => s.flowOpen)
  if (!open) return null
  return (
    <Suspense fallback={null}>
      <FlowWindow />
    </Suspense>
  )
}
