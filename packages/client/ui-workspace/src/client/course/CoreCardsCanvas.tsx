import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import { MarkdownText, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CORE_CARD_COLORS, isCoreCardColor, type CoreCardColor, type CoreCardLayout } from '@deepseek-ai/dsh-util-course-document'
import { CARD_HEIGHT, CARD_WIDTH, cardEdgePath, createCardBodies, layOutCards, stepCardBodies } from './core-card-layout.ts'
import type { CardEdge, CardPoint } from './core-card-layout.ts'
import { edgeKey, type CoreCard, type CoreCardDeck } from './core-cards.ts'
import css from './core-cards.module.css'

interface Camera extends CardPoint { readonly zoom: number }
interface Size { readonly width: number; readonly height: number }
interface Gesture {
  readonly pointer: number
  readonly card: string | undefined
  readonly start: CardPoint
  readonly origin: Camera
  readonly point: CardPoint | undefined
  moved: boolean
}

const INITIAL: Camera = { x: 0, y: 0, zoom: 1 }
const MIN_ZOOM = 0.02
const MAX_ZOOM = 3

function zoomLevel(zoom: number): number { return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom)) }
function centered(point: CardPoint, zoom: number, size: Size): Camera {
  return {
    zoom,
    x: size.width / 2 - (point.x + CARD_WIDTH / 2) * zoom,
    y: size.height / 2 - (point.y + CARD_HEIGHT / 2) * zoom,
  }
}

function readingZoom(size: Size): number {
  return zoomLevel(Math.min(1, (size.width - 52) / CARD_WIDTH, (size.height - 52) / CARD_HEIGHT))
}

function firstCardCamera(points: ReadonlyMap<string, CardPoint>, size: Size): Camera {
  const first = points.values().next().value
  return first === undefined ? INITIAL : centered(first, readingZoom(size), size)
}

function fitCards(points: ReadonlyMap<string, CardPoint>, size: Size): Camera {
  if (points.size === 0) return INITIAL
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const { x, y } of points.values()) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + CARD_WIDTH)
    bottom = Math.max(bottom, y + CARD_HEIGHT)
  }
  const zoom = zoomLevel(Math.min(1, (size.width - 72) / (right - left), (size.height - 72) / (bottom - top)))
  return centered({ x: (left + right - CARD_WIDTH) / 2, y: (top + bottom - CARD_HEIGHT) / 2 }, zoom, size)
}

const Flashcard = memo(function Flashcard({
  card, point, lifted, pressed, linking, color, labels, t, open, activate, context, flipped,
}: {
  readonly card: CoreCard
  readonly point: CardPoint
  readonly lifted: boolean
  readonly pressed: boolean
  readonly linking: boolean
  readonly color?: CoreCardColor | undefined
  readonly flipped: boolean
  readonly activate: (id: string) => void
  readonly context: (id: string, rect: DOMRect) => void
  readonly labels: MarkdownLabels
  readonly t: TranslateNS<'course'>
  readonly open: (path: string, anchor?: string) => void
}) {
  const setFrontFace = useCallback((element: HTMLDivElement | null) => {
    if (element !== null) element.inert = flipped
  }, [flipped])
  const setBackFace = useCallback((element: HTMLDivElement | null) => {
    if (element !== null) element.inert = !flipped
  }, [flipped])
  function openContext(event: MouseEvent<HTMLElement>): void {
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    const rect = event.currentTarget.getBoundingClientRect()
    context(card.id, new DOMRect(event.clientX || rect.left, event.clientY || rect.top, 0, 0))
  }
  return (
    <article
      className={css.card}
      data-core-card={card.id}
      data-flipped={flipped || undefined}
      data-lifted={lifted || undefined}
      data-pressed={pressed || undefined}
      data-link-source={linking || undefined}
      data-card-color={color}
      style={{ left: point.x, top: point.y, width: CARD_WIDTH, height: CARD_HEIGHT,
        '--card-group': color === undefined ? 'transparent' : CORE_CARD_COLORS[color] } as CSSProperties}
      aria-label={card.title}
      tabIndex={0}
      onContextMenu={openContext}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault()
          context(card.id, event.currentTarget.getBoundingClientRect())
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          activate(card.id)
        }
      }}
    >
      <div className={css.lift}>
        <div className={css.flipper}>
          <div className={css.face} ref={setFrontFace}>
            <h2 className={css.title} data-card-grip>{card.title}</h2>
            <div className={css.content} data-card-scroll>
              <MarkdownText text={card.question || t('coreCardQuestionMissing')} variant="compact" labels={labels} />
            </div>
            <div className={css.reviewFields}>
              <span>{t('coreCardConfidence')} · {card.review?.confidence ?? t('coreCardReviewPending')}</span>
              <span>{t('coreCardAssessment')} · {card.review?.assessmentFeedback ?? t('coreCardReviewPending')}</span>
            </div>
          </div>
          <div className={`${css.face} ${css.back}`} ref={setBackFace}>
            <h2 className={css.title} data-card-grip>{card.title}</h2>
            <div className={css.content} data-card-scroll>
              <MarkdownText text={card.answer || t('coreCardAnswerMissing')} variant="compact" labels={labels} />
              {card.lessons.length > 0 && (
                <div className={css.lessons}>
                  <h3>{t('coreCardApplicationLinks')}</h3>
                  {card.lessons.map(({ path, anchor, label }) => (
                    <button key={path + '#' + anchor} type="button" onClick={() => open(path, anchor)}>{label}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </article>
  )
})

/** Render the course's flashcards in a shared coordinate system with one viewport. */
export function CoreCardsCanvas({ deck, storage, focus, navigation, t, open }: {
  readonly deck: CoreCardDeck
  readonly storage: {
    readonly read: () => Promise<CoreCardLayout | null>
    readonly save: (layout: CoreCardLayout) => Promise<void>
    readonly link: (edge: CardEdge, linked: boolean) => Promise<void>
  }
  readonly focus?: number | undefined
  readonly navigation: number
  readonly t: TranslateNS<'course'>
  readonly open: (path: string, anchor?: string) => void
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const size = useRef<Size>({ width: 0, height: 0 })
  const [points, setPoints] = useState(() => layOutCards(deck.cards.map(card => card.id)))
  const positions = useRef(points)
  const bodies = useRef(createCardBodies(points))
  const colors = useRef(new Map<string, CoreCardColor>())
  const pin = useRef<{ id: string; point: CardPoint; released?: boolean }>()
  const physics = useRef<number>()
  const heat = useRef(0)
  const saveAfterMotion = useRef(false)
  const pendingLayoutWrite = useRef(Promise.resolve())
  const [ready, setReady] = useState(false)
  const [notice, setNotice] = useState('')
  const [pressed, setPressed] = useState<string>()
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set())
  const [menu, setMenu] = useState<{ id: string; rect: DOMRect; chooseTarget?: boolean }>()
  const [linkSource, setLinkSource] = useState<string>()
  const [linkEdits, setLinkEdits] = useState<readonly { edge: CardEdge; linked: boolean }[]>([])
  const savingLink = useRef(false)
  const mounted = useRef(false)
  const edges = useMemo(() => {
    const byKey = new Map(deck.edges.map(edge => [edgeKey(edge), edge]))
    for (const { edge, linked } of linkEdits) {
      if (linked) byKey.set(edgeKey(edge), edge)
      else byKey.delete(edgeKey(edge))
    }
    return [...byKey.values()]
  }, [deck.edges, linkEdits])
  useEffect(() => {
    if (linkEdits.length === 0) return
    const confirmed = new Set(deck.edges.map(edgeKey))
    const waiting = linkEdits.filter(({ edge, linked }) => confirmed.has(edgeKey(edge)) !== linked)
    if (waiting.length !== linkEdits.length) setLinkEdits(waiting)
  }, [deck.edges, linkEdits])
  const activeEdges = useRef(edges)
  useEffect(() => { activeEdges.current = edges }, [edges])
  const [camera, setCamera] = useState<Camera>(INITIAL)
  const cameraRef = useRef<Camera>(INITIAL)
  const animation = useRef<number>()
  const gesture = useRef<Gesture>()
  const [dragging, setDragging] = useState<string>()
  const [panning, setPanning] = useState(false)
  const labels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('copy'), copiedLabel: t('copied') }, footnotes: t('coreCardFootnotes'),
  }), [t])

  const updateCamera = useCallback((next: Camera) => {
    cameraRef.current = next
    setCamera(next)
  }, [])
  const saveLayout = useCallback(() => {
    const positionsToSave = [...positions.current].map(([id, { x, y }]) => ({ id, x, y, color: colors.current.get(id) }))
    pendingLayoutWrite.current = pendingLayoutWrite.current
      .then(() => storage.save({ version: 1, positions: positionsToSave }))
      .catch(() => { if (mounted.current) setNotice(t('coreCardLayoutError')) })
  }, [storage, t])

  const runPhysics = useCallback(() => {
    heat.current = 1
    saveAfterMotion.current = true
    if (physics.current !== undefined) return
    const tick = (): void => {
      const next = stepCardBodies(bodies.current, activeEdges.current, heat.current, pin.current)
      positions.current = next
      setPoints(next)
      const target = pin.current
      if (target?.released) {
        const point = next.get(target.id)
        if (point !== undefined && Math.hypot(point.x - target.point.x, point.y - target.point.y) < 0.5) pin.current = undefined
      }
      heat.current *= 0.94
      if (heat.current >= 0.012 || pin.current?.released === true) physics.current = requestAnimationFrame(tick)
      else {
        physics.current = undefined
        if (pin.current === undefined && saveAfterMotion.current) {
          saveAfterMotion.current = false
          saveLayout()
        }
      }
    }
    physics.current = requestAnimationFrame(tick)
  }, [saveLayout])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (physics.current !== undefined) cancelAnimationFrame(physics.current)
      physics.current = undefined
      if (saveAfterMotion.current) saveLayout()
      saveAfterMotion.current = false
    }
  }, [saveLayout])

  useEffect(() => {
    let active = true
    void storage.read().then((layout) => {
      if (!active) return
      const restored = new Map(positions.current)
      for (const point of layout?.positions ?? []) {
        if (!restored.has(point.id)) continue
        restored.set(point.id, { x: point.x, y: point.y })
        if (point.color !== undefined) colors.current.set(point.id, point.color)
      }
      positions.current = restored
      bodies.current = createCardBodies(restored)
      setPoints(restored)
      updateCamera(firstCardCamera(restored, size.current))
    }).catch(() => {
      if (active) setNotice(t('coreCardLayoutError'))
    }).finally(() => {
      if (active) setReady(true)
    })
    return () => { active = false }
  }, [storage, t, updateCamera])

  const updateLink = useCallback((edge: CardEdge, linked: boolean) => {
    if (savingLink.current) return
    const key = edgeKey(edge)
    if (activeEdges.current.some(other => edgeKey(other) === key) === linked) return
    savingLink.current = true
    setNotice('')
    void storage.link(edge, linked).then(() => {
      if (!mounted.current) return
      const retained = activeEdges.current.filter(other => edgeKey(other) !== key)
      activeEdges.current = linked ? [...retained, edge] : retained
      setLinkEdits(current => [...current.filter(item => edgeKey(item.edge) !== key), { edge, linked }])
      if (linked) runPhysics()
    }).catch(() => { if (mounted.current) setNotice(t('coreCardLinkError')) }).finally(() => { savingLink.current = false })
  }, [runPhysics, storage, t])

  const activate = useCallback((id: string) => {
    if (!ready || savingLink.current) return
    if (linkSource === undefined) {
      setFlipped((current) => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
      return
    }
    if (linkSource === id) return
    setLinkSource(undefined)
    updateLink({ from: linkSource, to: id }, true)
  }, [linkSource, ready, updateLink])

  const context = useCallback((id: string, rect: DOMRect) => {
    if (ready) { setPressed(undefined); setMenu({ id, rect }) }
  }, [ready])

  const stopCamera = useCallback(() => {
    if (animation.current !== undefined) cancelAnimationFrame(animation.current)
    animation.current = undefined
  }, [])
  const animateCamera = useCallback((to: Camera) => {
    stopCamera()
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      updateCamera(to)
      return
    }
    const from = cameraRef.current
    const start = performance.now()
    const frame = (now: number): void => {
      const remaining = 1 - Math.min(1, (now - start) / 460)
      const eased = 1 - remaining ** 3
      updateCamera({
        x: from.x + (to.x - from.x) * eased,
        y: from.y + (to.y - from.y) * eased,
        zoom: from.zoom + (to.zoom - from.zoom) * eased,
      })
      animation.current = remaining === 0 ? undefined : requestAnimationFrame(frame)
    }
    animation.current = requestAnimationFrame(frame)
  }, [stopCamera, updateCamera])

  const zoomAt = useCallback((factor: number, point: CardPoint) => {
    stopCamera()
    const from = cameraRef.current
    const zoom = zoomLevel(from.zoom * factor)
    const ratio = zoom / from.zoom
    updateCamera({ x: point.x - (point.x - from.x) * ratio, y: point.y - (point.y - from.y) * ratio, zoom })
  }, [stopCamera, updateCamera])

  useEffect(() => {
    const element = viewport.current
    if (element === null) return
    const measure = (): void => {
      const next = { width: element.clientWidth, height: element.clientHeight }
      const before = size.current
      if (next.width === 0 || next.height === 0 || (before.width === next.width && before.height === next.height)) return
      stopCamera()
      size.current = next
      const current = cameraRef.current
      updateCamera(before.width === 0 ? firstCardCamera(positions.current, next) : {
        x: current.x + (next.width - before.width) / 2,
        y: current.y + (next.height - before.height) / 2,
        zoom: current.zoom,
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const wheel = (event: WheelEvent): void => {
      const target = event.target
      if (!event.ctrlKey && target instanceof Element && target.closest('[data-card-scroll]') !== null) {
        const scroller = target.closest<HTMLElement>('[data-card-scroll]')
        if (scroller !== null && scroller.scrollHeight > scroller.clientHeight + 1) return
      }
      event.preventDefault()
      const bounds = element.getBoundingClientRect()
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.current.height : 1)
      zoomAt(Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.0024), { x: event.clientX - bounds.left, y: event.clientY - bounds.top })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      element.removeEventListener('wheel', wheel)
      stopCamera()
    }
  }, [stopCamera, updateCamera, zoomAt])

  useEffect(() => {
    if (!ready || focus === undefined) return
    const card = deck.cards.find(item => item.start <= focus && focus < item.end)
    const point = card === undefined ? undefined : positions.current.get(card.id)
    if (point === undefined) return
    const box = size.current
    animateCamera(centered(point, readingZoom(box), box))
  }, [animateCamera, deck.cards, focus, navigation, ready])

  function begin(event: PointerEvent<HTMLDivElement>): void {
    if (!ready || !event.isPrimary || event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element) || target.closest('button, a, input, textarea') !== null) return
    const card = target.closest<HTMLElement>('[data-core-card]')?.dataset.coreCard
    event.preventDefault()
    target.closest<HTMLElement>('[data-core-card]')?.focus({ preventScroll: true })
    setPressed(card)
    stopCamera()
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = {
      pointer: event.pointerId, card, origin: cameraRef.current,
      point: card === undefined ? undefined : positions.current.get(card),
      start: { x: event.clientX, y: event.clientY }, moved: false,
    }
  }

  function move(event: PointerEvent<HTMLDivElement>): void {
    const active = gesture.current
    if (active === undefined || event.pointerId !== active.pointer) return
    const dx = event.clientX - active.start.x
    const dy = event.clientY - active.start.y
    if (!active.moved && Math.hypot(dx, dy) < 4) return
    if (!active.moved) {
      active.moved = true
      setPressed(undefined)
      setDragging(active.card)
      setPanning(active.card === undefined)
    }
    const { card, origin, point } = active
    if (card === undefined || point === undefined) {
      updateCamera({ x: origin.x + dx, y: origin.y + dy, zoom: origin.zoom })
      return
    }
    pin.current = { id: card, point: { x: point.x + dx / origin.zoom, y: point.y + dy / origin.zoom } }
    runPhysics()
  }

  function end(event: PointerEvent<HTMLDivElement>): void {
    const active = gesture.current
    if (active?.pointer !== event.pointerId) return
    gesture.current = undefined
    setPressed(undefined)
    if (active.moved && active.card !== undefined && pin.current !== undefined) {
      if (event.type === 'pointerup') pin.current.released = true
      else pin.current = undefined
      saveLayout()
      runPhysics()
    }
    if (!active.moved && active.card !== undefined && event.type === 'pointerup') activate(active.card)
    setDragging(undefined)
    setPanning(false)
  }

  const zoomCenter = (factor: number): void => zoomAt(factor, { x: size.current.width / 2, y: size.current.height / 2 })
  function keyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && linkSource !== undefined) { setLinkSource(undefined); return }
    if (event.target !== event.currentTarget) return
    const keys: Readonly<Record<string, CardPoint>> = {
      ArrowLeft: { x: 60, y: 0 }, ArrowRight: { x: -60, y: 0 },
      ArrowUp: { x: 0, y: 60 }, ArrowDown: { x: 0, y: -60 },
    }
    const delta = keys[event.key]
    if (delta !== undefined) {
      event.preventDefault()
      stopCamera()
      const current = cameraRef.current
      updateCamera({ x: current.x + delta.x, y: current.y + delta.y, zoom: current.zoom })
    }
  }

  const linkedCards = menu === undefined ? [] : deck.cards.filter(card => edges.some(edge =>
    (edge.from === menu.id && edge.to === card.id) || (edge.to === menu.id && edge.from === card.id)))

  return (
    <div
      className={css.viewport}
      ref={viewport}
      tabIndex={0}
      role="region"
      aria-label={t('coreCardsCanvas')}
      data-core-canvas
      data-panning={panning || undefined}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={keyDown}
      style={{ backgroundPosition: `${camera.x}px ${camera.y}px`, backgroundSize: `${Math.max(14, 28 * camera.zoom)}px` }}
    >
      <div className={css.world} style={{ transform: `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom})` }}>
        <svg className={css.edges} width="1" height="1" aria-hidden="true">
          {edges.map((edge) => {
            const from = points.get(edge.from)
            const to = points.get(edge.to)
            return from === undefined || to === undefined ? null : (
              <path key={edgeKey(edge)} d={cardEdgePath(from, to)} vectorEffect="non-scaling-stroke" />
            )
          })}
        </svg>
        {deck.cards.map((card) => {
          const point = points.get(card.id)
          return point === undefined ? null : <Flashcard key={card.id} card={card} point={point}
            lifted={dragging === card.id} pressed={pressed === card.id} linking={linkSource === card.id}
            flipped={flipped.has(card.id)} color={colors.current.get(card.id)} labels={labels} t={t}
            open={open} activate={activate} context={context} />
        })}
      </div>
      {(linkSource !== undefined || notice !== '') && (
        <div className={css.notice} role="status">{linkSource === undefined ? notice : t('coreCardLinkTarget')}</div>
      )}
      <Menu
        key={menu?.chooseTarget ? 'unlink' : 'actions'}
        open={menu !== undefined}
        anchor={null}
        portal
        autoFocus
        getAnchorRect={() => menu?.rect ?? null}
        selectedId={menu === undefined || menu.chooseTarget ? undefined : colors.current.get(menu.id) ?? 'clear'}
        items={menu?.chooseTarget ? [
          { type: 'label', id: 'unlink-list', text: t('coreCardRemoveLink') },
          ...linkedCards.map(card => ({ id: card.id, label: card.title })),
        ] : [
          { type: 'label', id: 'groups', text: t('coreCardColorGroup') },
          ...Object.entries(CORE_CARD_COLORS).flatMap(([id, color]) => isCoreCardColor(id) ? [{
            id, label: t(`coreCardColor.${id}`), icon: <span className={css.swatch} style={{ backgroundColor: color }} />,
          }] : []),
          { id: 'clear', label: t('coreCardClearColor') },
          { type: 'separator', id: 'separator' },
          { id: 'link', label: t('coreCardCreateLink'), disabled: deck.cards.length < 2 },
          { id: 'unlink', label: t('coreCardRemoveLink'), disabled: linkedCards.length === 0 },
        ]}
        onClose={() => setMenu(undefined)}
        onSelect={(action) => {
          if (menu === undefined) return
          if (!menu.chooseTarget && action === 'unlink') { setMenu({ ...menu, chooseTarget: true }); return }
          setMenu(undefined)
          if (menu.chooseTarget) {
            setLinkSource(undefined)
            if (linkedCards.some(card => card.id === action)) updateLink({ from: menu.id, to: action }, false)
            return
          }
          if (action === 'link') { setNotice(''); setLinkSource(menu.id); return }
          if (isCoreCardColor(action)) colors.current.set(menu.id, action)
          else if (action === 'clear') colors.current.delete(menu.id)
          saveLayout()
        }}
      />
      {deck.cards.length === 0 && <p className={css.empty}>{t('coreCardsEmpty')}</p>}
      <div className={css.toolbar} role="group" aria-label={t('coreCardsZoom')}>
        <button type="button" title={t('coreCardsZoomOut')} aria-label={t('coreCardsZoomOut')} onClick={() => zoomCenter(1 / 1.2)}>−</button>
        <button type="button" title={t('coreCardsFit')} aria-label={t('coreCardsFit')}
          onClick={() => animateCamera(fitCards(positions.current, size.current))}>{Math.round(camera.zoom * 100)}%</button>
        <button type="button" title={t('coreCardsZoomIn')} aria-label={t('coreCardsZoomIn')} onClick={() => zoomCenter(1.2)}>+</button>
      </div>
    </div>
  )
}
