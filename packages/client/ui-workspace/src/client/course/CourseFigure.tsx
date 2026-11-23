import { useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { InteractivePage } from './InteractivePage.tsx'
import css from './workbench.module.css'
import displayCss from './study-display.module.css'

export function CourseImage({ src, alt, unavailable }: { src: string; alt: string; unavailable: string }) {
  const [failed, setFailed] = useState<string>()
  return failed === src ? <span role="status" className={css.notice}>{alt ? `${alt} · ${unavailable}` : unavailable}</span>
    : <img className={css.image} src={src} alt={alt} loading="lazy" onError={() => setFailed(src)} />
}

function reference(value: string): { path: string; alt: string } | undefined {
  try {
    const data: unknown = JSON.parse(value)
    if (typeof data === 'object' && data !== null && 'path' in data && 'alt' in data
      && typeof data.path === 'string' && typeof data.alt === 'string') return { path: data.path, alt: data.alt }
  } catch {
    // A hand-edited reference may be incomplete while the reader is open.
  }
  return undefined
}

/** Resolve a block-level course-relative figure without exposing asset URLs to Markdown. */
export function CourseFigure({ value, id, paths, t }: {
  value: string
  id: string
  paths: readonly string[]
  t: TranslateNS<'course'>
}) {
  const figure = reference(value)
  const unavailable = t('displayUnavailable')
  if (figure === undefined) return <p className={css.notice} role="status">{unavailable}</p>
  const { path, alt } = figure
  const page = path.startsWith('附件/可视化/') && /\.html$/iu.test(path)
  const image = /\.(?:png|jpe?g|gif|webp|bmp|svg)$/iu.test(path)
  if (!paths.includes(path) || (!page && !image))
    return <p className={css.notice} role="status">{alt} · {unavailable}</p>
  const query = new URLSearchParams({ id, path })
  return <figure className={displayCss.display}>
    {page
      ? <InteractivePage src={`/api/better-learning/course-demo?${query}`} title={alt || t('studyInteractive')} unavailable={unavailable} />
      : <CourseImage src={`/api/better-learning/course-asset?${query}`} alt={alt} unavailable={unavailable} />}
    {alt && <figcaption>{alt}</figcaption>}
  </figure>
}
