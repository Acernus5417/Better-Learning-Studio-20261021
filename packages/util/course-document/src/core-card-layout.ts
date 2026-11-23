/** Course-local canvas state, stored separately from authored card Markdown. */
export const CORE_CARD_COLORS = { lime: '#a3e635', amber: '#facc15', pink: '#f472b6', cyan: '#22d3ee', violet: '#c084fc' } as const
export type CoreCardColor = keyof typeof CORE_CARD_COLORS

export interface CoreCardLayout {
  readonly version: 1
  readonly positions: readonly {
    readonly id: string
    readonly x: number
    readonly y: number
    readonly color?: CoreCardColor | undefined
  }[]
}

export function isCoreCardColor(value: unknown): value is CoreCardColor {
  return typeof value === 'string' && Object.hasOwn(CORE_CARD_COLORS, value)
}

export function isCoreCardLayout(value: unknown): value is CoreCardLayout {
  if (typeof value !== 'object' || value === null || !('version' in value) || value.version !== 1
    || !('positions' in value) || !Array.isArray(value.positions) || value.positions.length > 10000) return false
  const ids = new Set<string>()
  const coordinate = (entry: unknown): boolean => typeof entry === 'number' && Number.isFinite(entry) && Math.abs(entry) <= 10_000_000
  return value.positions.every((point: unknown) => {
    if (typeof point !== 'object' || point === null || !('id' in point) || typeof point.id !== 'string'
      || point.id.length === 0 || point.id.length > 1024 || ids.has(point.id)
      || !('x' in point) || !coordinate(point.x) || !('y' in point) || !coordinate(point.y)
      || ('color' in point && point.color !== undefined && !isCoreCardColor(point.color))) return false
    ids.add(point.id)
    return true
  })
}
