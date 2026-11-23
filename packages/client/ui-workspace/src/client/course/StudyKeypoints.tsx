import { useState } from 'react'
import { renderTexToReact } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { coursePlainText, parseCourseDocument, type KeypointEvidence, type KeypointResponse } from '@deepseek-ai/dsh-util-course-document'
import css from './study-display.module.css'

export type OpenKeypointSource = (response: KeypointResponse, evidence: KeypointEvidence) => Promise<void>

const kinds = {
  definition: 'keypointDefinition', mechanism: 'keypointMechanism', condition: 'keypointCondition',
  procedure: 'keypointProcedure', fact: 'keypointFact', caution: 'keypointCaution', open_question: 'keypointQuestion',
} as const

function KeypointText({ text }: { text: string }) {
  const nodes = parseCourseDocument(text).nodes.flatMap(node => node.type === 'paragraph' ? node.children ?? [] : [node])
  return <>{nodes.map(node => <span key={node.start}>
    {node.type === 'inlineMath' || node.type === 'math' ? renderTexToReact(node.value ?? '', false) : coursePlainText(node)}
  </span>)}</>
}

export function PublishedStudyKeypoints(props: PropsRuntime<'conversation.chat.inline-result'> & PropsLocale<'course'> & {
  readonly openKeypointSource: OpenKeypointSource
}) {
  const result = props.useProjection('courseKeypoints')?.[String(props.resultSeq)]
  const [sourceError, setSourceError] = useState('')
  const { t, openKeypointSource } = props
  if (result === undefined) return null
  const renderPoints = (points: KeypointResponse['points'], start: number) => <ol start={start}>
    {points.map(point => <li key={point.id}>
      <strong><KeypointText text={point.title} /></strong> <small>{t(kinds[point.kind])}</small>
      <p><KeypointText text={point.claim} /></p>
      <div className={css.controls}>
        {point.evidences.map((evidence, index) => <button type="button" key={evidence.id} title={evidence.quote} onClick={() => {
          setSourceError('')
          void openKeypointSource(result, evidence).catch((error: unknown) => {
            setSourceError(error instanceof Error ? error.message : t('keypointSourceUnavailable'))
          })
        }}>{t('keypointSource')}{point.evidences.length > 1 ? ' ' + (index + 1) : ''}</button>)}
        {'web_sources' in point && point.web_sources.map(item => <a key={item.url}
          href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>)}
      </div>
    </li>)}
  </ol>
  const warnings = result.display.warnings
  const visible = result.display.can_expand ? result.points.slice(0, 3) : result.points
  return <section className={css.display} aria-label={t('keypointOverview')}>
    <strong><KeypointText text={result.topic.title} /></strong>
    {result.summary.text !== null && <p><KeypointText text={result.summary.text} /></p>}
    {result.points.length > 0 ? <>
      {renderPoints(visible, 1)}
      {result.display.can_expand && <details>
        <summary>{t('keypointMore')}</summary>
        {renderPoints(result.points.slice(visible.length), visible.length + 1)}
      </details>}
      {result.schema_version === 1 && <div className={css.controls}>
        <button type="button" disabled>{t('keypointCard')}</button>
        <small>{t('keypointCardUnavailable')}</small>
      </div>}
    </> : <p role="status">{t('keypointEmpty')}</p>}
    {result.schema_version === 2 && result.web_check !== 'searched' && <p>{t('keypointWebUnavailable')}</p>}
    {result.schema_version === 1 && warnings.includes('BOUNDED_SOURCE') && <p>{t('keypointBounded')}</p>}
    {warnings.includes('SOURCE_STALE') && <p>{t('keypointStale')}</p>}
    {warnings.includes('VISUAL_CONTENT_UNREADABLE') && <p>{t('keypointVisualGap')}</p>}
    {result.points.length > 0 && warnings.includes('EVIDENCE_DROPPED') && <p>{t('keypointDropped')}</p>}
    {sourceError && <p role="status">{sourceError}</p>}
  </section>
}
