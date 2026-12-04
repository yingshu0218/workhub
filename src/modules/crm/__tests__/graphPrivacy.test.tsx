// @vitest-environment jsdom
import { it, expect } from 'vitest'
import { renderHook, waitFor, cleanup } from '@testing-library/react'
import 'fake-indexeddb/auto'
import { useForceGraph } from '@/modules/crm/graph/useForceGraph'
import type { GraphLayout } from '@/modules/crm/graph/types'
const size = { w: 900, h: 480 }
it('a deleted or unavailable graph clears previous private labels and nodes', async () => {
  const before: GraphLayout = {
    nodes: [
      {
        id: 'activities/private',
        kind: 'activity',
        label: 'private erased source',
        radius: 20,
        slot: 'project',
      },
    ],
    links: [],
  }
  const hook = renderHook(({ graph }) => useForceGraph(graph, size), {
    initialProps: { graph: before },
  })
  await waitFor(() => expect(hook.result.current.nodes.length).toBe(1))
  hook.rerender({ graph: { nodes: [], links: [] } })
  await waitFor(() => expect(hook.result.current.nodes.length).toBe(0))
  cleanup()
})
