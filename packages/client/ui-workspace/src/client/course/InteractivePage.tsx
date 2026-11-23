import { useEffect, useRef, useState } from 'react'
import css from './study-display.module.css'

interface Size { readonly width: number; readonly height: number }
interface PageSize extends Size { readonly availableWidth: number }

function dimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 32_768
}

function FittedPage({ src, title }: { src: string; title: string }) {
  const holder = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [available, setAvailable] = useState<Size>()
  const [page, setPage] = useState<PageSize>()
  const askForSize = () => { frame.current?.contentWindow?.postMessage('course-demo:measure', '*') }

  useEffect(() => {
    const container = holder.current
    if (container === null) return
    const viewport = container.closest<HTMLElement>('[data-course-reader-viewport], [data-conversation-scroll]')
    const figure = container.parentElement
    function measureAvailable(): void {
      if (container === null || container.clientWidth === 0) return
      const width = container.clientWidth
      const extras = (figure?.offsetHeight ?? container.offsetHeight) - container.offsetHeight
      const height = Math.max(1, (viewport?.clientHeight || window.innerHeight) - Math.max(0, extras))
      setAvailable(old => old?.width === width && old.height === height ? old : { width, height })
    }
    function receive(event: MessageEvent<unknown>): void {
      const iframe = frame.current
      if (iframe === null || event.source !== iframe.contentWindow || event.origin !== 'null') return
      const data = event.data
      if (typeof data !== 'object' || data === null || !('type' in data) || data.type !== 'course-demo:size'
        || !('width' in data) || !dimension(data.width) || !('height' in data) || !dimension(data.height)
        || !('viewportWidth' in data) || !dimension(data.viewportWidth) || Math.abs(data.viewportWidth - iframe.clientWidth) > 1) return
      const { width, height } = data
      const availableWidth = container?.clientWidth ?? 0
      setPage(old => old?.width === width && old.height === height && old.availableWidth === availableWidth ? old
        : { width, height, availableWidth })
    }
    const observer = new ResizeObserver(measureAvailable)
    observer.observe(container)
    if (viewport !== null) observer.observe(viewport)
    if (figure !== null) observer.observe(figure)
    window.addEventListener('resize', measureAvailable)
    window.addEventListener('message', receive)
    measureAvailable()
    askForSize()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measureAvailable)
      window.removeEventListener('message', receive)
    }
  }, [])

  // Let responsive pages reflow when the available width changes.
  const layout = available !== undefined && page?.availableWidth === available.width
    ? { width: Math.max(page.width, available.width), height: page.height } : undefined
  const scale = layout && available ? Math.min(1, available.width / layout.width, available.height / layout.height) : 1
  const height = layout ? Math.ceil(layout.height * scale) : available?.height
  const style = layout && available ? {
    width: layout.width, height: layout.height, transform: `scale(${scale})`, left: (available.width - layout.width * scale) / 2,
  } : undefined
  return <div ref={holder} className={css.fittedPage} style={{ height }}>
    <iframe ref={frame} className={css.interactive} src={src} title={title} sandbox="allow-scripts"
      referrerPolicy="no-referrer" style={style} onLoad={askForSize} />
  </div>
}

/** Fit an isolated HTML demo into the reading or conversation viewport. */
export function InteractivePage({ src, title, unavailable }: { src: string; title: string; unavailable: string }) {
  const [verified, setVerified] = useState<{ src: string; ok: boolean }>()
  useEffect(() => {
    const controller = new AbortController()
    void fetch(src, { signal: controller.signal }).then(async (response) => {
      if (response.body !== null) await response.body.cancel()
      if (!controller.signal.aborted) setVerified({ src, ok: response.ok && response.headers.get('content-type')?.startsWith('text/html') === true })
    }).catch(() => {
      if (!controller.signal.aborted) setVerified({ src, ok: false })
    })
    return () => controller.abort()
  }, [src])

  if (verified?.src !== src) return null
  if (!verified.ok) return <p role="status">{unavailable}</p>
  return <FittedPage key={src} src={src} title={title} />
}
