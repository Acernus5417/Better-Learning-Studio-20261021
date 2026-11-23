import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import type { CourseDocument } from '@deepseek-ai/dsh-util-course-document'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { outlineBranches } from './Outline.tsx'
import type { OutlineBranch } from './Outline.tsx'
import css from './outline-mind-map.module.css'

interface Point {
  readonly title: string
  readonly start?: number | undefined
  readonly x: number
  readonly y: number
  readonly hue: number
}

const HUES = [218, 163, 290, 34, 343, 192]
const WIDTH = 152
const HEIGHT = 44
const ROW = 62
const COLUMN = 198

function mapLayout(title: string, headings: CourseDocument['headings']) {
  const roots = outlineBranches(headings)
  const singleTitle = roots.length === 1 && roots[0]?.heading.depth === 1 ? roots[0] : undefined
  const branches = singleTitle?.children ?? roots
  const points: Point[] = []
  const lines: { from: Point; to: Point }[] = []
  let nextRow = 0
  let maxDepth = 0
  function visit(branch: OutlineBranch, depth: number, hue: number): Point {
    maxDepth = Math.max(maxDepth, depth)
    const children = branch.children.map(child => visit(child, depth + 1, hue))
    const first = children[0]
    const last = children.at(-1)
    const y = first === undefined || last === undefined ? nextRow++ * ROW : (first.y + last.y) / 2
    const point = { title: branch.heading.text, start: branch.heading.start, x: depth * COLUMN, y, hue }
    points.push(point)
    for (const to of children) lines.push({ from: point, to })
    return point
  }
  const children = branches.map((branch, index) => visit(branch, 1, HUES[index % HUES.length] ?? 218))
  const root = { title: singleTitle?.heading.text ?? title, start: singleTitle?.heading.start,
    x: 0, y: ((children[0]?.y ?? 0) + (children.at(-1)?.y ?? 0)) / 2, hue: 218 }
  for (const to of children) lines.push({ from: root, to })
  points.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
  return { points: [root, ...points], lines, root, width: maxDepth * COLUMN + WIDTH, height: Math.max(0, nextRow - 1) * ROW + HEIGHT }
}

function color(hue: number): CSSProperties {
  return { '--map-branch': `hsl(${hue} 62% 53%)` } as CSSProperties
}

/** Visual navigation for the same heading tree used by the text outline. */
export function OutlineMindMap({ title, headings, focus, open, t, label = t('mindMap'), selectable, fitWidth = false }: {
  readonly title: string
  readonly headings: CourseDocument['headings']
  readonly focus?: number | undefined
  readonly open: (start: number) => void
  readonly t: TranslateNS<'course'>
  readonly label?: string
  readonly selectable?: (start: number) => boolean
  readonly fitWidth?: boolean
}) {
  const layout = useMemo(() => mapLayout(title, headings), [title, headings])
  const viewport = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const nextScroll = useRef<{ left: number; top: number }>()
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number }>()
  const active = headings.findLast(heading => focus !== undefined && heading.start <= focus)?.start

  const setScale = useCallback((scale: number, pointer?: { x: number; y: number }) => {
    const element = viewport.current
    if (element === null) return
    const next = Math.max(0.12, Math.min(2.6, scale))
    if (zoom === next) return
    const x = pointer?.x ?? element.clientWidth / 2
    const y = pointer?.y ?? element.clientHeight / 2
    const factor = next / zoom
    nextScroll.current = { left: Math.max(0, (element.scrollLeft + x - 22) * factor + 22 - x),
      top: Math.max(0, (element.scrollTop + y - 22) * factor + 22 - y) }
    setZoom(next)
  }, [zoom])

  useLayoutEffect(() => {
    if (nextScroll.current !== undefined) viewport.current?.scrollTo(nextScroll.current)
    nextScroll.current = undefined
  }, [zoom])

  useLayoutEffect(() => {
    const element = viewport.current
    if (element === null) return
    const size = () => {
      if (element.clientWidth === 0) return false
      const fit = Math.min(1, Math.max(fitWidth ? 0.12 : 0.72, (element.clientWidth - 44) / layout.width))
      nextScroll.current = { left: 0, top: Math.max(0, (layout.root.y + HEIGHT / 2) * fit + 22 - element.clientHeight / 2) }
      setZoom(fit)
      element.scrollTo(nextScroll.current)
      return true
    }
    if (size()) return
    const observer = new ResizeObserver(() => { if (size()) observer.disconnect() })
    observer.observe(element)
    return () => observer.disconnect()
  }, [fitWidth, layout])

  useEffect(() => {
    const element = viewport.current
    if (element === null) return
    function wheel(event: WheelEvent): void {
      if (!event.ctrlKey || element === null) return
      event.preventDefault()
      const bounds = element.getBoundingClientRect()
      setScale(zoom * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.004),
        { x: event.clientX - bounds.left, y: event.clientY - bounds.top })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [setScale, zoom])

  function startDrag(event: PointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || !event.isPrimary || !(event.target instanceof Element) || event.target.closest('button')) return
    const element = event.currentTarget
    const bounds = element.getBoundingClientRect()
    if (event.clientX - bounds.left >= element.clientWidth || event.clientY - bounds.top >= element.clientHeight) return
    event.preventDefault()
    element.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop }
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>): void {
    const origin = drag.current
    if (origin?.id !== event.pointerId) return
    event.currentTarget.scrollTo(origin.left + origin.x - event.clientX, origin.top + origin.y - event.clientY)
  }

  return <section className={css.panel} aria-label={label}>
    <div className={css.viewport} ref={viewport} tabIndex={0} aria-label={label} data-fit-width={fitWidth || undefined}
      onPointerDown={startDrag} onPointerMove={moveDrag} onLostPointerCapture={() => { drag.current = undefined }}>
      {headings.length === 0 ? <p className={css.empty}>{t('mindMapEmpty')}</p> : (
        <div className={css.extent} style={{ width: layout.width * zoom + 44, height: layout.height * zoom + 44 }}>
          <div className={css.world} style={{ transform: `scale(${zoom})` }}>
            <svg className={css.edges} width={layout.width} height={layout.height} aria-hidden="true">
              {layout.lines.map(({ from, to }) => {
                const x = from.x + WIDTH
                const y1 = from.y + HEIGHT / 2
                const y2 = to.y + HEIGHT / 2
                const bend = x + (to.x - x) * 0.58
                const arc = Math.abs(y1 - y2) < 1 ? 9 : 0
                return <path key={to.start} style={color(to.hue)} d={`M${x},${y1} C${bend},${y1 - arc} ${bend},${y2 + arc} ${to.x},${y2}`} />
              })}
            </svg>
            {layout.points.map((point) => {
              const style = { ...color(point.hue), left: point.x, top: point.y, width: WIDTH, height: HEIGHT }
              const root = point === layout.root
              return point.start === undefined || selectable?.(point.start) === false
                ? <div key={point.start ?? 'root'} className={css.node} title={point.title} data-root={root || undefined} style={style}><span>{point.title}</span></div> : (
                  <button type="button" key={point.start} className={css.node} title={point.title} data-root={root || undefined}
                    aria-current={active === point.start ? 'location' : undefined} style={style}
                    onClick={() => { if (point.start !== undefined) open(point.start) }}><span>{point.title}</span></button>
                )
            })}
          </div>
        </div>
      )}
    </div>
    {headings.length > 0 && <div className={css.controls} role="group" aria-label={t('coreCardsZoom')}>
      <button type="button" aria-label={t('coreCardsZoomOut')} onClick={() => setScale(zoom / 1.2)}>−</button>
      <button type="button" aria-label={t('mindMapFit')} onClick={() => {
        const element = viewport.current
        if (element !== null) setScale(Math.min((element.clientWidth - 44) / layout.width, (element.clientHeight - 44) / layout.height, 1))
      }}>{Math.round(zoom * 100)}%</button>
      <button type="button" aria-label={t('coreCardsZoomIn')} onClick={() => setScale(zoom * 1.2)}>+</button>
    </div>}
  </section>
}
