import { useEffect, useState } from 'react'
import { IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { STUDY_VISUAL_ID, type StudyDisplay } from '@deepseek-ai/dsh-util-course-document'
import { InteractivePage } from './InteractivePage.tsx'
import css from './study-display.module.css'

/** Display a published visual at its result whenever the answer has no matching fence. */
export function PublishedStudyVisual({ turn, resultSeq, useProjection, t }: PropsRuntime<'conversation.chat.inline-result'> & PropsLocale<'course'>) {
  const display = useProjection('courseStudyDisplays')?.[String(turn)]?.find(item => item.resultSeq === resultSeq)
  return display === undefined || display.referenceStep !== undefined ? null : <Display key={display.resultSeq} display={display} t={t} />
}

export function InlineStudyVisual({ turn, step, value, useProjection, t }: PropsRuntime<'conversation.chat.assistant.fence'> & PropsLocale<'course'>) {
  const id = value.trim()
  const displays = useProjection('courseStudyDisplays')?.[String(turn)]
  if (!STUDY_VISUAL_ID.test(id)) return <p role="status">{t('displayUnavailable')}</p>
  const display = displays?.findLast(item => item.id === id)
  if (display === undefined) return <p role="status">{t('displayUnavailable')}</p>
  return display.referenceStep === step ? <Display key={display.resultSeq} display={display} t={t} /> : null
}

const studyMediaUrl = (courseId: string, asset: string) =>
  `/api/better-learning/study-media?${new URLSearchParams({ id: courseId, asset })}`

export function Display({ display, t }: { display: StudyDisplay; t: TranslateNS<'course'> }) {
  if (display.page !== undefined) {
    const title = display.title || t('studyInteractive')
    return <figure className={css.display}>
      <figcaption>{title}</figcaption>
      <InteractivePage src={studyMediaUrl(display.courseId, display.page)} title={title} unavailable={t('displayUnavailable')} />
    </figure>
  }
  return <FrameDisplay display={display} t={t} />
}

function FrameDisplay({ display, t }: { display: StudyDisplay; t: TranslateNS<'course'> }) {
  const [index, setIndex] = useState(0)
  const [presented, setPresented] = useState<number>()
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState<number>()
  const count = display.frames.length
  const current = display.frames[index]
  const shown = presented === undefined ? undefined : display.frames[presented]
  const animating = playing && index < count - 1
  useEffect(() => {
    if (!animating || presented !== index) return
    const timer = window.setTimeout(() => setIndex(index + 1), display.intervalMs)
    return () => window.clearTimeout(timer)
  }, [animating, display.intervalMs, index, presented])
  useEffect(() => {
    if (!playing) return
    const pause = () => { if (document.hidden) setPlaying(false) }
    document.addEventListener('visibilitychange', pause)
    return () => document.removeEventListener('visibilitychange', pause)
  }, [playing])
  if (current === undefined) return null
  const select = (next: number) => { setPlaying(false); setFailed(undefined); setIndex(next) }
  const caption = shown?.label ?? ''
  // Promote the already-decoded candidate in place. A superseded image loses
  // its pending marker before its asynchronous decode can replace the frame.
  const frames = presented === undefined || presented === index || shown === undefined
    ? [{ index, frame: current }] : [{ index: presented, frame: shown }, { index, frame: current }]
  return <figure className={css.display}>
    {display.title && <figcaption>{display.title}</figcaption>}
    <div className={count > 1 ? css.frameViewport : undefined} aria-busy={count > 1 && presented !== index && failed !== index}>
      {frames.map(({ index: position, frame }) => {
        const pending = count > 1 && position !== presented
        const reject = (image: HTMLImageElement) => {
          if (!image.isConnected || (count > 1 && image.dataset.pendingFrame !== 'true')) return
          setFailed(position)
          setPlaying(false)
        }
        if (count === 1 && failed === position) return null
        return <img key={position} src={studyMediaUrl(display.courseId, frame.asset)}
          data-pending-frame={pending || undefined}
          alt={pending ? '' : frame.label || display.title || t('displayMedia')}
          aria-hidden={pending || undefined}
          onLoad={(event) => {
            const image = event.currentTarget
            if (count === 1) { setPresented(position); return }
            void image.decode().then(() => {
              if (image.isConnected && image.dataset.pendingFrame === 'true') {
                setFailed(undefined)
                setPresented(position)
              }
            }, () => reject(image))
          }}
          onError={event => reject(event.currentTarget)} />
      })}
      {failed === index && <p role="status" className={count > 1 ? css.frameError : undefined}>{t('displayUnavailable')}</p>}
    </div>
    {caption && caption !== display.title && <p aria-live="polite">{caption}</p>}
    {count > 1 && <div className={css.controls}>
      {display.controls === 'choices' && display.frames.map((frame, position) =>
        <button key={position} type="button" aria-pressed={position === index} onClick={() => select(position)}>
          {frame.label || `${t('displayFrame')} ${position + 1}`}
        </button>)}
      {display.controls === 'slider' && <label className={css.slider}>{t('displayFrame')}
        <input type="range" min={0} max={count - 1} value={index} aria-valuetext={current.label || `${index + 1} / ${count}`}
          onChange={event => select(event.currentTarget.valueAsNumber)} />
      </label>}
      {(display.controls === 'steps' || display.controls === 'playback') && <>
        <button type="button" className={css.stepButton} aria-label={t('displayPreviousStep')}
          title={t('displayPreviousStep')} disabled={index === 0} onClick={() => select(index - 1)}>
          <IconChevronLeftOutlineRegular size={16} />
        </button>
        <span className={css.stepProgress} aria-live={current.label ? undefined : 'polite'}>
          {t('displayStepProgress', { step: (presented ?? index) + 1, total: count })}
        </span>
        <button type="button" className={css.stepButton} aria-label={t('displayNextStep')}
          title={t('displayNextStep')} disabled={index === count - 1} onClick={() => select(index + 1)}>
          <IconChevronRightOutlineRegular size={16} />
        </button>
      </>}
      {display.controls === 'playback' && <button type="button" onClick={() => {
        if (index === count - 1) select(0)
        setPlaying(!animating)
      }}>{t(animating ? 'displayPause' : 'displayPlay')}</button>}
    </div>}
  </figure>
}
