export interface CardPoint { readonly x: number; readonly y: number }
export interface CardEdge { readonly from: string; readonly to: string }

export const CARD_WIDTH = 352
export const CARD_HEIGHT = CARD_WIDTH * 9 / 16
const COLLISION_WIDTH = CARD_WIDTH + 22
const COLLISION_HEIGHT = CARD_HEIGHT + 22
const HORIZONTAL_SPACING = CARD_WIDTH + 78
const VERTICAL_SPACING = CARD_HEIGHT + 56
const LINK_DISTANCE = CARD_WIDTH + 55
const VELOCITY_DECAY = 0.64

interface Body {
  x: number
  y: number
  vx: number
  vy: number
}

export function layOutCards(ids: readonly string[]): ReadonlyMap<string, CardPoint> {
  const columns = Math.max(1, Math.ceil(Math.sqrt(ids.length * 1.2)))
  return new Map(ids.map((id, index) => {
    const row = Math.floor(index / columns)
    return [id, { x: ((index % columns) + (row % 2) * 0.5) * HORIZONTAL_SPACING, y: row * VERTICAL_SPACING }]
  }))
}

export function createCardBodies(points: ReadonlyMap<string, CardPoint>): Map<string, Body> {
  return new Map([...points].map(([id, point]) => [id, { ...point, vx: 0, vy: 0 }]))
}

function keepDistance(bodies: ReadonlyMap<string, Body>, pinned?: string): void {
  // Rectangle collisions replace the graph's circular collision radius.
  // A grid limits checks to neighboring cells and is refreshed on each pass.
  const grid = new Map<string, [string, Body][]>()
  const cell = (body: Body) => [Math.floor(body.x / COLLISION_WIDTH), Math.floor(body.y / COLLISION_HEIGHT)] as const
  for (const [id, body] of bodies) {
    const [x, y] = cell(body)
    const key = `${x}:${y}`
    const bucket = grid.get(key)
    if (bucket === undefined) grid.set(key, [[id, body]])
    else bucket.push([id, body])
  }
  for (const [id, body] of bodies) {
    const [x, y] = cell(body)
    for (let column = x - 1; column <= x + 1; column++) {
      for (let row = y - 1; row <= y + 1; row++) {
        for (const [otherId, other] of grid.get(`${column}:${row}`) ?? []) {
          if (otherId <= id) continue
          const dx = other.x - body.x
          const dy = other.y - body.y
          const horizontal = COLLISION_WIDTH - Math.abs(dx)
          const vertical = COLLISION_HEIGHT - Math.abs(dy)
          if (horizontal <= 0 || vertical <= 0) continue
          const axis = horizontal < vertical ? 'x' : 'y'
          const delta = axis === 'x' ? dx : dy
          const correction = Math.min(16, Math.min(horizontal, vertical)) * (delta < 0 ? -1 : 1)
          const weight = id === pinned ? 0 : otherId === pinned ? 1 : 0.5
          body[axis] -= correction * weight
          other[axis] += correction * (1 - weight)
          if (axis === 'x') { body.vx *= 0.4; other.vx *= 0.4 }
          else { body.vy *= 0.4; other.vy *= 0.4 }
        }
      }
    }
  }
}

/** Advance a fixed simulation step with damped link springs and local rectangle collisions. */
export function stepCardBodies(
  bodies: ReadonlyMap<string, Body>, edges: readonly CardEdge[], heat: number,
  pin?: { readonly id: string; readonly point: CardPoint },
): ReadonlyMap<string, CardPoint> {
  for (const edge of edges) {
    const from = bodies.get(edge.from)
    const to = bodies.get(edge.to)
    if (from === undefined || to === undefined) continue
    const dx = to.x + to.vx - from.x - from.vx
    const dy = to.y + to.vy - from.y - from.vy
    const distance = Math.hypot(dx, dy)
    if (distance <= LINK_DISTANCE) continue
    const spring = Math.min(5, (distance - LINK_DISTANCE) * 0.035) * heat / distance
    if (pin?.id !== edge.from) { from.vx += dx * spring; from.vy += dy * spring }
    if (pin?.id !== edge.to) { to.vx -= dx * spring; to.vy -= dy * spring }
  }
  for (const [id, body] of bodies) {
    if (id === pin?.id) {
      const dx = pin.point.x - body.x
      const dy = pin.point.y - body.y
      const step = Math.min(1, 26 / Math.max(1, Math.hypot(dx, dy)))
      body.x += dx * step
      body.y += dy * step
      body.vx = 0
      body.vy = 0
    } else {
      body.vx = Math.max(-12, Math.min(12, body.vx * VELOCITY_DECAY))
      body.vy = Math.max(-12, Math.min(12, body.vy * VELOCITY_DECAY))
      body.x += body.vx
      body.y += body.vy
    }
  }
  for (let iteration = 0; iteration < 3; iteration++) keepDistance(bodies, pin?.id)
  return new Map([...bodies].map(([id, { x, y }]) => [id, { x, y }]))
}

/** Choose facing sides before computing Bézier control points. */
export function cardEdgePath(from: CardPoint, to: CardPoint): string {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (Math.abs(dx / CARD_WIDTH) >= Math.abs(dy / CARD_HEIGHT)) {
    const direction = dx >= 0 ? 1 : -1
    const x1 = from.x + (direction > 0 ? CARD_WIDTH : 0)
    const x2 = to.x + (direction > 0 ? 0 : CARD_WIDTH)
    const y1 = from.y + CARD_HEIGHT / 2
    const y2 = to.y + CARD_HEIGHT / 2
    const bend = Math.min(160, Math.max(20, Math.abs(x2 - x1) * 0.52)) * direction
    return `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`
  }
  const direction = dy >= 0 ? 1 : -1
  const y1 = from.y + (direction > 0 ? CARD_HEIGHT : 0)
  const y2 = to.y + (direction > 0 ? 0 : CARD_HEIGHT)
  const x1 = from.x + CARD_WIDTH / 2
  const x2 = to.x + CARD_WIDTH / 2
  const bend = Math.min(160, Math.max(20, Math.abs(y2 - y1) * 0.52)) * direction
  return `M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 - bend} ${x2},${y2}`
}
