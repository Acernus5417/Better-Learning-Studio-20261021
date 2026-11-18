import { useEffect, useState } from 'react'
import css from './study-display.module.css'

/** Load a standalone demo in an opaque-origin frame with no host bridge. */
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
  return <iframe className={css.interactive} src={src} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" />
}
