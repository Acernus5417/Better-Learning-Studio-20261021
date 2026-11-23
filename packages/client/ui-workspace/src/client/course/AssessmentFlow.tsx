/** Course assessment forms and answer-only presentation inside the middle column. */
import { useRef, useState } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { FormEvent } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AssessmentAttemptView, AssessmentCommand, AssessmentCommandResult, AssessmentConfidence, AssessmentMode,
  AssessmentReport, AssessmentView,
} from '@deepseek-ai/dsh-util-course-document'
import type { AssessmentTarget } from './assessment-model.ts'
import { AssessmentPlanForm, AssessmentQuestionForm, AssessmentQuestionReview, AssessmentTermForm,
  type AssessmentSend } from './AssessmentAuthoring.tsx'
import css from './assessment.module.css'

const input = (form: FormData, name: string): string => String(form.get(name) ?? '')
const masteryLevels = ['assessmentLevel0', 'assessmentLevel1', 'assessmentLevel2', 'assessmentLevel3', 'assessmentLevel4', 'assessmentLevel5'] as const
const methodLabels = { objective: 'assessmentObjective', structured: 'assessmentStructured', dialogue: 'assessmentDialogue' } as const
const confidenceLabels = { low: 'assessmentLow', medium: 'assessmentMedium', high: 'assessmentHigh', unknown: 'assessmentUnknown' } as const

function AnswerForm({ t, send, busy, attempt }: { t: TranslateNS<'course'>; send: AssessmentSend; busy: boolean; attempt: AssessmentAttemptView }) {
  const card = attempt.next
  if (card === undefined) return <p role="status">{t('assessmentQuestionUnavailable')}</p>
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (card === undefined) return
    const form = new FormData(event.currentTarget)
    void send({ kind: 'submit-answer', attemptId: attempt.id, releaseId: card.releaseId, answer: input(form, 'answer'),
      skipped: false, confidence: (input(form, 'confidence') || 'unknown') as AssessmentConfidence, reason: input(form, 'reason'),
      block: input(form, 'block'), help: form.get('help') === 'on' })
  }
  return <form className={css.form} onSubmit={submit}>
    <h2>{t(card.dialogue ? 'assessmentFeynmanQuestion' : 'assessmentQuestionNumber')} {card.ordinal} / {card.total}</h2>
    <p className={css.questionText}>{card.prompt}</p>
    {card.kind === 'choice' ? <fieldset className={css.options}>
      <legend>{t('assessmentChooseAnswer')}</legend>
      {card.options.map(option => <label className={css.check} key={option.id}>
        <input type="radio" name="answer" value={option.id} required /><span>{option.id}. {option.label}</span>
      </label>)}
    </fieldset> : <label>{t('assessmentAnswer')}{card.unit ? ` (${card.unit})` : ''}
      {card.kind === 'open' ? <textarea name="answer" maxLength={16000} required rows={4} /> : <input name="answer" maxLength={1000} required />}
    </label>}
    {!card.dialogue && <>
      <label>{t('assessmentSelfConfidence')}<select name="confidence" defaultValue="unknown">
        {Object.entries(confidenceLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
      {card.kind !== 'open' && <label>{t(card.requiresReason ? 'assessmentReasonRequired' : 'assessmentReasonOptional')}
        <textarea name="reason" required={card.requiresReason} maxLength={4000} /></label>}
      <label>{t('assessmentBlock')}<select name="block" defaultValue=""><option value="">—</option>
        <option value="not-stuck">{t('assessmentNotStuck')}</option><option value="concept">{t('assessmentConcept')}</option>
        <option value="condition">{t('assessmentCondition')}</option><option value="procedure">{t('assessmentProcedure')}</option>
        <option value="forgotten">{t('assessmentForgotten')}</option><option value="未学过">{t('assessmentUnlearned')}</option>
      </select></label>
      <label className={css.check}><input type="checkbox" name="help" />{t('assessmentReceivedHelp')}</label>
    </>}
    <div className={css.actions}>
      <button type="submit" disabled={busy} data-primary>{t('assessmentSubmit')}</button>
      <button type="button" disabled={busy} onClick={() => { void send({ kind: 'submit-answer', attemptId: attempt.id,
        releaseId: card.releaseId, answer: '', skipped: true, confidence: 'unknown', help: false }) }}>{t('assessmentSkip')}</button>
    </div>
  </form>
}

function AttemptControls({ t, send, busy, attempt }: { t: TranslateNS<'course'>; send: AssessmentSend; busy: boolean; attempt: AssessmentAttemptView }) {
  return <section className={css.stage} aria-label={t('assessmentAttempt')}>
    <h2>{t(attempt.formal ? 'assessmentFormalAttempt' : 'assessmentLimitedAttempt')}</h2>
    {attempt.limitation !== undefined && <p className={css.muted}>{attempt.limitation}</p>}
    <p aria-live="polite">{t('assessmentSavedAnswers')} {attempt.completed} / {attempt.total}</p>
    {attempt.followup !== undefined ? <form className={css.form} onSubmit={(event) => {
      event.preventDefault()
      if (attempt.followup !== undefined) void send({ kind: 'submit-observation', attemptId: attempt.id,
        releaseId: attempt.followup.releaseId, text: input(new FormData(event.currentTarget), 'explanation'), skipped: false })
    }}>
      {attempt.followup.dialogue !== undefined && <div>
        <strong>{t('assessmentFeynmanOriginal')}</strong>
        <p className={css.questionText}>{attempt.followup.dialogue.answer}</p>
      </div>}
      <label>{attempt.followup.dialogue?.prompt ?? t('assessmentFollowup')}
        <textarea name="explanation" required maxLength={4000} /></label>
      <div className={css.actions}>
        <button type="submit" disabled={busy}>{t('assessmentSaveObservation')}</button>
        <button type="button" disabled={busy} onClick={() => {
          if (attempt.followup !== undefined) void send({ kind: 'submit-observation', attemptId: attempt.id,
            releaseId: attempt.followup.releaseId, text: '', skipped: true })
        }}>{t('assessmentSkipObservation')}</button>
      </div>
    </form> : attempt.status === 'answering'
      && <AnswerForm key={attempt.next?.releaseId ?? 'missing'} t={t} send={send} busy={busy} attempt={attempt} />}
    <div className={css.actions}>
      {attempt.status === 'ready' && attempt.completed < attempt.total &&
        <button type="button" disabled={busy} data-primary onClick={() => { void send({ kind: 'release-question', attemptId: attempt.id }) }}>
          {t('assessmentRelease')}</button>}
      {attempt.status === 'paused' ? <button type="button" disabled={busy} onClick={() => { void send({ kind: 'resume-attempt', attemptId: attempt.id }) }}>
        {t('assessmentResume')}</button> : <button type="button" disabled={busy} onClick={() => { void send({ kind: 'pause-attempt', attemptId: attempt.id }) }}>
        {t('assessmentPause')}</button>}
      <button type="button" disabled={busy} onClick={() => { void send({ kind: 'finish-attempt', attemptId: attempt.id }) }}>
        {t(attempt.completed === attempt.total ? 'assessmentHandIn' : 'assessmentFinishPartial')}</button>
    </div>
  </section>
}

function AnswerReview({ t, send, busy, attempt }: { t: TranslateNS<'course'>; send: AssessmentSend; busy: boolean; attempt: AssessmentAttemptView }) {
  if (attempt.review.length === 0) return null
  return <details className={css.stage}>
    <summary>{t('assessmentAnswerReviews')}</summary>
    {attempt.review.map((row, index) => <form key={row.id} className={css.form} onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      void send({ kind: 'review-answer', attemptId: attempt.id, releaseId: row.id, reviewer: input(form, 'reviewer'),
        coverage: input(form, 'coverage') as 'observed' | 'absent' | 'unseen',
        supports: input(form, 'supports') as 'understand' | 'explain' | 'none', note: input(form, 'note') })
    }}>
      <strong>{t('assessmentAnswer')} {index + 1} {row.reviewed ? `· ${t('assessmentReviewed')}` : ''}</strong>
      <p className={css.questionText}>{row.answer}</p>{row.reason && <p className={css.questionText}>{row.reason}</p>}
      <label>{t('assessmentReviewer')}<input name="reviewer" required maxLength={180} /></label>
      <label>{t('assessmentCriterion')}<select name="coverage">
        <option value="unseen">{t('assessmentUnseen')}</option><option value="absent">{t('assessmentAbsent')}</option>
        <option value="observed">{t('assessmentObserved')}</option></select></label>
      <label>{t('assessmentOpenSupport')}<select name="supports">
        <option value="none">—</option><option value="understand">{t('assessmentLevel1')}</option><option value="explain">{t('assessmentLevel2')}</option>
      </select></label>
      <label>{t('assessmentReviewNote')}<textarea name="note" required maxLength={4000} /></label>
      <button type="submit" disabled={busy}>{t('assessmentSaveReview')}</button>
    </form>)}
  </details>
}

type HistoricalEvidence = {
  id: string
  title: string
  time: string
  reason: string
  next: string
  current: boolean
  withdrawn?: string
  questions: readonly { id: string; releaseId: string; qualified: boolean }[] }
type History = { entries: HistoricalEvidence[]; before: number }
type Query = <T>(query: 'history' | 'report', knowledgeId?: string, before?: number) => Promise<T>

function GoldForm({ item, send, t, busy }: { item: HistoricalEvidence; send: AssessmentSend; t: TranslateNS<'course'>; busy: boolean }) {
  const eligible = item.questions.filter(question => question.qualified)
  return <details className={css.stage}>
    <summary>{t('assessmentGoldReview')}</summary>
    <form className={css.form} onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const releaseId = input(form, 'release')
      const meta = { evidenceId: item.id, reviewer: input(form, 'reviewer'), note: input(form, 'note'),
        blind: true as const, adjudicates: form.get('referee') === 'on' }
      const misconception = input(form, 'mc').trim()
      void send({ kind: 'record-gold', gold: releaseId === ''
        ? { ...meta, kind: 'mastery', level: Number(input(form, 'level')) }
        : { ...meta, kind: 'item', releaseId, verdict: input(form, 'verdict') as 'correct' | 'incorrect' | 'ungradable',
          ...(misconception === '' ? {} : { misconception }) } })
    }}>
      <label>{t('assessmentReviewer')}<input name="reviewer" required maxLength={180} /></label>
      <label>{t('assessmentGoldItem')}<select name="release"><option value="">{t('assessmentGoldMastery')}</option>
        {eligible.map(question => <option key={question.releaseId} value={question.releaseId}>{question.id}</option>)}</select></label>
      <label>{t('assessmentGoldLevel')}<select name="level">{masteryLevels.map((label, level) => <option key={label} value={level}>{t(label)}</option>)}</select></label>
      {eligible.length > 0 && <>
        <label>{t('assessmentGoldVerdict')}<select name="verdict"><option value="correct">{t('assessmentCorrect')}</option>
          <option value="incorrect">{t('assessmentIncorrect')}</option><option value="ungradable">{t('assessmentUngradable')}</option></select></label>
        <label>{t('assessmentGoldMC')}<input name="mc" maxLength={180} /></label>
      </>}
      <label>{t('assessmentReviewNote')}<textarea name="note" required maxLength={4000} /></label>
      <label className={css.check}><input type="checkbox" required />{t('assessmentBlindAttestation')}</label>
      <label className={css.check}><input type="checkbox" name="referee" />{t('assessmentAdjudicates')}</label>
      <button type="submit" disabled={busy}>{t('assessmentSaveReview')}</button>
    </form>
  </details>
}

function AssessmentAudit({ t, query, send, busy, knowledgeId }: { t: TranslateNS<'course'>; query: Query; send: AssessmentSend; busy: boolean; knowledgeId: string }) {
  const [history, setHistory] = useState<History>()
  const [report, setReport] = useState<AssessmentReport>()
  const [error, setError] = useState('')
  function read(older = false): void {
    setError('')
    void query<History>('history', knowledgeId, older ? history?.before : undefined).then((value) => {
      setHistory(older && history !== undefined ? { entries: [...history.entries, ...value.entries], before: value.before } : value)
    }).catch((reason: unknown) => { setError(String(reason)) })
  }
  return <details className={css.stage}>
    <summary>{t('assessmentAudit')}</summary>
    <div className={css.actions}>
      <button type="button" onClick={() => { read() }}>{t('assessmentHistory')}</button>
      <button type="button" onClick={() => { void query<AssessmentReport>('report').then(setReport).catch((reason: unknown) => { setError(String(reason)) }) }}>
        {t('assessmentStatistics')}</button>
      <button type="button" disabled={busy} title={t('assessmentExportWarning')} onClick={() => { void send({ kind: 'export-ledgers' }) }}>
        {t('assessmentExport')}</button>
    </div>
    {error && <p role="status">{error}</p>}
    {report !== undefined && <dl className={css.metrics} aria-label={t('assessmentStatistics')}>
      <div><dt>{t('assessmentIssued')}</dt><dd>{report.issued}</dd></div><div><dt>{t('assessmentSubmitted')}</dt><dd>{report.submitted}</dd></div>
      <div><dt>{t('assessmentFormalItems')}</dt><dd>{report.formal}</dd></div>
      <div><dt>{t('assessmentEffectiveRate')}</dt><dd>{report.effectiveRate === null ? '—' : `${(100 * report.effectiveRate).toFixed(1)}%`}</dd></div>
      <div><dt>{t('assessmentAgreement')}</dt><dd>{report.agreement === null ? t('assessmentNoGold') : `${(100 * report.agreement).toFixed(1)}%`}</dd></div>
      <div><dt>{t('assessmentDiagnosticCoverage')}</dt><dd>{report.diagnostics.classified} / {report.diagnostics.gold}</dd></div>
      <div><dt>{t('assessmentDiagnosticMatches')}</dt><dd>{report.diagnostics.matched} / {report.diagnostics.gold}</dd></div>
      <div><dt>{t('assessmentMasteryAgreement')}</dt><dd>{report.masteryAgreement.exact} / {report.masteryAgreement.gold}</dd></div>
      <div><dt>{t('assessmentMasteryAdjacent')}</dt><dd>{report.masteryAgreement.adjacent} / {report.masteryAgreement.gold}</dd></div>
      <div><dt>{t('assessmentReportStatus')}</dt><dd>{t(report.status === 'eligible' ? 'assessmentReportEligible' : 'assessmentExploratory')}</dd></div>
    </dl>}
    {history?.entries.map(item => <article key={item.id} className={css.draft}>
      <strong>{item.title} · {item.time.slice(0, 10)}</strong><p>{item.reason}</p>
      {!item.current && <p>{t('assessmentHistoricalBasis')}</p>}
      {item.withdrawn === undefined && <GoldForm item={item} t={t} send={send} busy={busy} />}
      {item.withdrawn === undefined ? <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        void send({ kind: 'withdraw-evidence', evidenceId: item.id, reason: input(new FormData(event.currentTarget), 'reason') })
          .then((result) => { if (result !== undefined) read() })
      }}>
        <label>{t('assessmentRetireReason')}<input name="reason" required maxLength={4000} /></label>
        <button type="submit" disabled={busy}>{t('assessmentWithdrawEvidence')}</button>
      </form> : <p>{t('assessmentWithdrawn')} · {item.withdrawn}</p>}
    </article>)}
    {history?.before !== undefined && history.before > 0 && <button type="button" onClick={() => { read(true) }}>{t('assessmentOlder')}</button>}
  </details>
}

interface FlowProps {
  readonly t: TranslateNS<'course'>
  readonly view: AssessmentView | undefined
  readonly selected: AssessmentTarget | null
  readonly candidates: readonly AssessmentTarget[]
  readonly command: (value: AssessmentCommand, id: string, revision: number) => Promise<AssessmentCommandResult>
  readonly query: Query
  readonly refresh: () => void
}

/** Run the confirmed scope and present only the fields appropriate to the current phase. */
export function AssessmentFlow({ t, view, selected, candidates, command, query, refresh }: FlowProps) {
  const [working, setBusy] = useState(false)
  const [committed, setCommitted] = useState(0)
  const busy = working || (view !== undefined && view.revision < committed)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const operation = useRef<{ key: string; id: string; revision: number }>()
  const inFlight = useRef(false)
  const round = view?.round
  const attempt = round?.attempt
  const live = attempt !== undefined && attempt.status !== 'finished'
  const target = round?.targets.find(item => item.id === selected?.knowledgeId) ?? round?.targets[0]
  const complete = round?.phase === 'frozen' || round?.phase === 'intervened'
  const send: AssessmentSend = async (value) => {
    if (view === undefined || inFlight.current || view.revision < committed) return
    const key = JSON.stringify(value)
    if (operation.current?.key !== key) operation.current = { key, id: randomUUID(), revision: view.revision }
    const current = operation.current
    inFlight.current = true
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await command(value, current.id, current.revision)
      operation.current = undefined
      setCommitted(previous => Math.max(previous, result.revision))
      setNotice(result.exported === undefined ? t(result.publication === undefined ? 'assessmentSaved' : 'assessmentPublished')
        : t('assessmentExport') + ' · ' + result.exported.path)
      refresh()
      return result
    } catch (reason) {
      if (reason instanceof Error && 'code' in reason && typeof reason.code === 'string') operation.current = undefined
      setError(reason instanceof Error ? reason.message : String(reason))
      refresh()
      return undefined
    } finally { setBusy(false); inFlight.current = false }
  }
  function confirm(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void send({ kind: 'confirm-scope', selected: selected?.knowledgeId ?? view?.knowledge[0]?.id ?? '',
      ...(selected === null ? {} : { sourceVersion: selected.sourceVersion }),
      scope: input(form, 'scope') as 'knowledge' | 'chapter' | 'core' | 'course' | 'remaining' | 'selection',
      selectedIds: form.getAll('candidate').map(String),
      mode: input(form, 'mode') as AssessmentMode, confirmDelivery: form.get('confirm') === 'on' })
  }
  if (view === undefined) return null
  const title = view.admission.status === 'formal' ? 'assessmentFormalAdmission'
    : view.admission.status === 'limited' ? 'assessmentLimitedAdmission' : 'assessmentBlockedAdmission'
  return <section className={css.flow} data-live-assessment={live || undefined} aria-label={t('assessmentWorkflow')} aria-busy={busy}>
    {busy && <p className={css.muted} role="status">{t('assessmentProcessing')}</p>}
    {notice && <p className={css.muted} role="status">{notice}</p>}
    {error && <p className={css.flowError} role="alert">{error}</p>}
    {live ? <AttemptControls t={t} send={send} busy={busy} attempt={attempt} /> : <>
      <div className={css.actions}><strong>{t(title)}</strong>
        {round !== undefined && <span>{round.targets.length} K · {round.mode}</span>}</div>
      {round === undefined && view.admission.reasons.length > 0 && <ul className={css.limitations}>
        {view.admission.reasons.map(reason => <li key={reason}>{reason}</li>)}
      </ul>}
      {(round === undefined || complete) && <details className={css.stage} open={round === undefined}>
        <summary>{t('assessmentScope')}</summary>
        <form className={css.form} onSubmit={confirm}>
          <div className={css.actions}>
            <label>{t('assessmentScope')}<select name="scope" defaultValue={candidates.length > 0 ? 'selection' : selected === null ? 'course' : 'knowledge'}>
              {candidates.length > 0 && <option value="selection">{t('assessmentBySelection')}</option>}
              <option value="knowledge">{t('assessmentByKnowledge')}</option><option value="chapter">{t('assessmentByChapter')}</option>
              <option value="core">{t('assessmentByCore')}</option><option value="course">{t('assessmentByCourse')}</option>
              {round !== undefined && round.nextCount > 0 && <option value="remaining">{t('assessmentRemaining')} ({round.nextCount})</option>}
            </select></label>
            <label>{t('assessmentModeChoice')}<select name="mode" defaultValue="practice">
              <option value="practice">{t('assessmentPractice')}</option><option value="closed">{t('assessmentClosed')}</option>
              <option value="open">{t('assessmentOpenBook')}</option>
            </select></label>
          </div>
          {candidates.map(candidate => <label key={candidate.knowledgeId} className={css.check}>
            <input type="checkbox" name="candidate" value={candidate.knowledgeId} defaultChecked />
            {candidate.chapterTitle} · {candidate.knowledgeTitle}</label>)}
          <label className={css.check}><input type="checkbox" name="confirm" />{t('assessmentConfirmDelivery')}</label>
          <button type="submit" disabled={busy || view.admission.status === 'blocked' || view.knowledge.length === 0} data-primary>{t('assessmentConfirmScope')}</button>
        </form>
      </details>}
      <AssessmentTermForm t={t} send={send} busy={busy} terms={view.terms} />
      {round !== undefined && target !== undefined && <div className={css.target} key={target.id}>
        <h2>{target.title} <span className={css.muted}>{target.id}</span></h2>
        <details className={css.stage} open={target.plan === undefined && !complete}>
          <summary>{t('assessmentPlanAndQuestions')}</summary>
          <div className={css.actions}>
            <button type="button" disabled={busy} onClick={() => { void send({ kind: 'prepare-questions', knowledgeId: target.id }) }}>
              {t('assessmentGenerate')}</button>
            {selected?.questionPath && selected.knowledgeId === target.id
              && !target.questions.some(question => question.publicPath === selected.questionPath) &&
              <button type="button" disabled={busy} onClick={() => {
                if (selected.questionPath !== undefined) void send({ kind: 'import-question', knowledgeId: target.id, path: selected.questionPath })
              }}>{t('assessmentImportQuestion')}</button>}
          </div>
          {target.plan !== undefined && <details className={css.stage}>
            <summary>{t('assessmentOptionalPlan')} · {t(methodLabels[target.plan.method])}</summary>
            <AssessmentPlanForm key={JSON.stringify(target.plan)} t={t} send={send} busy={busy}
              knowledgeId={target.id} plan={target.plan} />
          </details>}
          <details className={css.stage}>
            <summary>{t('assessmentAddQuestion')}</summary>
            <AssessmentQuestionForm t={t} send={send} busy={busy} knowledgeId={target.id} terms={view.terms} />
          </details>
          {target.questions.map(question => <AssessmentQuestionReview key={question.id} question={question}
            knowledgeId={target.id} t={t} send={send} busy={busy} />)}
        </details>
        {target.insufficient && <p className={css.muted}>{target.insufficient}</p>}
        {!complete && <div className={css.actions}>
          <button type="button" disabled={busy || target.settled || !target.questions.some(question => question.status === 'passed' || question.status === 'provisional')} data-primary
            onClick={() => { void send({ kind: 'start-attempt', knowledgeId: target.id }) }}>{t('assessmentStart')}</button>
        </div>}
        {!complete && !target.settled && <details className={css.stage}>
          <summary>{t('assessmentInsufficient')}</summary>
          <form className={css.form} onSubmit={(event) => {
            event.preventDefault()
            void send({ kind: 'mark-insufficient', knowledgeId: target.id, reason: input(new FormData(event.currentTarget), 'reason') })
          }}><label>{t('assessmentFinding')}<input name="reason" required maxLength={4000} /></label>
            <button type="submit" disabled={busy}>{t('assessmentMarkInsufficient')}</button></form>
        </details>}
        {complete && <details className={css.stage}>
          <summary>{t('assessmentRecheck')}</summary>
          <form className={css.form} onSubmit={(event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            const purpose = input(form, 'purpose').trim()
            void send({ kind: 'schedule-recheck', knowledgeId: target.id, ...(purpose ? { purpose } : {}), allowSeen: form.get('seen') === 'on' })
          }}><label>{t('assessmentRecheckPurpose')}<input name="purpose" maxLength={4000} /></label>
            <label className={css.check}><input type="checkbox" name="seen" />{t('assessmentSeenRecheck')}</label>
            <button type="submit" disabled={busy}>{t('assessmentStartRecheck')}</button></form>
        </details>}
      </div>}
      {round?.reviewAttempts.map(item => <AnswerReview key={item.id} t={t} send={send} busy={busy} attempt={item} />)}
      {round !== undefined && !complete && <div className={css.actions}>
        <button type="button" disabled={busy} data-primary onClick={() => { void send({ kind: 'freeze-round' }) }}>{t('assessmentFreeze')}</button>
        <button type="button" disabled={busy} onClick={() => { void send({ kind: 'close-round' }) }}>{t('assessmentCloseRound')}</button>
      </div>}
      {complete && <section className={css.stage} aria-label={t('assessmentResults')}>
        <h2>{t('assessmentResults')}</h2>
        {view.mastery.filter(item => round?.targets.some(candidate => candidate.id === item.knowledgeId))
          .map(item => <article key={item.knowledgeId} className={css.draft}>
            <strong>{item.title} · {t(masteryLevels[item.level] ?? 'assessmentLevel0')}</strong>
            <p>{t('assessmentSystemConfidence')} {t(confidenceLabels[item.confidence])} · {item.confirmations}</p>
            <p>{item.reason}</p><p>{item.next}</p>
          </article>)}
        <div className={css.actions}>
          <button type="button" disabled={busy} onClick={() => { void send({ kind: 'preview-feedback' }) }}>{t('assessmentPreview')}</button>
        </div>
        {view.preview !== undefined && <div className={css.draft}>
          <strong>{view.preview.path}</strong><pre className={css.feedback}>{view.preview.markdown}</pre>
          <button type="button" disabled={busy} data-primary onClick={() => {
            if (view.preview !== undefined) void send({ kind: 'publish-feedback', previewId: view.preview.id })
          }}>{t(view.preview.pending ? 'assessmentResumePublication' : 'assessmentPublish')}</button>
        </div>}
      </section>}
      <AssessmentAudit key={target?.id ?? ''} t={t} query={query} send={send} busy={busy} knowledgeId={target?.id ?? ''} />
    </>}
  </section>
}
