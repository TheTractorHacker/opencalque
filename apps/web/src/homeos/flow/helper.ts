import { flowHelper, type FlowHelperRequest } from '@opencalque/homeos/flow-team'

/* One more core for the solver: a worker of the flow worker's (`worker.ts`), ended with it. */

const hear = flowHelper((reply) => self.postMessage(reply))
self.onmessage = ({ data }: MessageEvent<FlowHelperRequest>) => hear(data)
