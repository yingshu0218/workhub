import type { SimulationNodeDatum } from 'd3-force'
import type { CanvasColorSlot } from './themes'

export interface GraphNode extends SimulationNodeDatum {
  id: string
  kind: 'customer' | 'project' | 'txn' | 'todo' | 'note' | 'activity'
  label: string
  slot: CanvasColorSlot
  radius: number
}

export interface GraphLink {
  id: string
  source: string | GraphNode
  target: string | GraphNode
  kind: 'belongs' | 'relation'
  label: string
}

export interface GraphLayout {
  nodes: GraphNode[]
  links: GraphLink[]
}
