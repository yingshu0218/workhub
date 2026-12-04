import { useEffect, useRef, useState } from 'react'
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Simulation,
} from 'd3-force'
import type { GraphLayout, GraphLink, GraphNode } from './types'

const COLLIDE_PADDING = 26
const REBUILD_DEBOUNCE_MS = 250
const EMPTY_LAYOUT: GraphLayout = { nodes: [], links: [] }

export function useForceGraph(graph: GraphLayout, { w, h }: { w: number; h: number }) {
  const [layout, setLayout] = useState(EMPTY_LAYOUT)
  const simRef = useRef<Simulation<GraphNode, undefined> | null>(null)
  const prevNodesRef = useRef(new Map<string, Pick<GraphNode, 'x' | 'y' | 'vx' | 'vy'>>())

  useEffect(() => {
    if (!graph.nodes.length) {
      prevNodesRef.current.clear()
      setLayout(EMPTY_LAYOUT)
      return
    }
    if (w === 0 || h === 0) return

    let frame: number | undefined
    // 连续查询变化合并重建，保留仍在图中的节点坐标，避免回跳到初始布局。
    const timer = setTimeout(() => {
      const nodes = graph.nodes.map((node) => ({ ...node, ...prevNodesRef.current.get(node.id) }))
      const links = graph.links.map((link) => ({ ...link }))
      const sim = forceSimulation<GraphNode>(nodes)
        .force(
          'link',
          forceLink<GraphNode, GraphLink>(links)
            .id((node) => node.id)
            .distance((link) =>
              link.kind === 'relation'
                ? 60
                : (link.source as GraphNode).kind === 'customer' ||
                    (link.target as GraphNode).kind === 'customer'
                  ? 90
                  : 70,
            )
            .strength((link) => (link.kind === 'relation' ? 0.6 : 0.4)),
        )
        .force(
          'collide',
          forceCollide<GraphNode>().radius((node) => node.radius + COLLIDE_PADDING),
        )
        .force('charge', forceManyBody().strength(-320))
        .force('center', forceCenter(w / 2, h / 2))
        // 提高停止阈值，缩短初始漂移，让「适应画布」更早按稳定坐标计算。
        .alphaDecay(0.03)
        .alphaMin(0.06)

      sim.on('tick', () => {
        if (frame !== undefined) return
        frame = requestAnimationFrame(() => {
          frame = undefined
          setLayout({ nodes, links })
        })
      })
      simRef.current = sim
      setLayout({ nodes, links })
    }, REBUILD_DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
      const active = simRef.current
      if (active) {
        prevNodesRef.current = new Map(
          active.nodes().map(({ id, x, y, vx, vy }) => [id, { x, y, vx, vy }]),
        )
        active.stop()
        simRef.current = null
      }
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [graph, w, h])

  return { ...layout, simRef }
}
