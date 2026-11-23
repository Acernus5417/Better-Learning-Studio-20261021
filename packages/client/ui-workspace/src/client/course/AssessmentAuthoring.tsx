/** Human confirmation, candidate creation and independent review controls. */
import { useState } from 'react'
import type { FormEvent } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AssessmentCommand, AssessmentCommandResult, AssessmentPlanInput, AssessmentQuestionDraft, AssessmentQuestionView, AssessmentTerm,
} from '@deepseek-ai/dsh-util-course-document'
import css from './assessment.module.css'

export type AssessmentSend = (command: AssessmentCommand) => Promise<AssessmentCommandResult | undefined>
const input = (form: FormData, name: string): string => String(form.get(name) ?? '').trim()
const lines = (value: string): string[] => value.split(/\r?\n/u).map(item => item.trim()).filter(Boolean)
const flag = (form: FormData, name: string): boolean => form.get(name) === 'on'

export function AssessmentPlanForm({ t, send, busy, knowledgeId, plan }: {
  t: TranslateNS<'course'>
  send: AssessmentSend
  busy: boolean
  knowledgeId: string
  plan?: AssessmentPlanInput | undefined
}) {
  function save(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const risk = input(form, 'risk')
    void send({ kind: 'review-plan', knowledgeId, plan: {
      goal: input(form, 'goal'),
      counterexample: input(form, 'counterexample'), disproof: input(form, 'disproof'), observations: lines(input(form, 'observations')),
      prerequisite: input(form, 'prerequisite') as AssessmentPlanInput['prerequisite'], references: lines(input(form, 'references')),
      ...(risk ? { sourceRisk: risk } : {}),
    } })
  }
  return <form className={css.form} onSubmit={save}>
    <label>{t('assessmentGoal')}<input name="goal" defaultValue={plan?.goal} required maxLength={4000} /></label>
    <p className={css.muted}>{t('assessmentCriterionHelp')}</p>
    <label>{t('assessmentCounterexample')}<textarea name="counterexample" defaultValue={plan?.counterexample} required maxLength={4000} /></label>
    <label>{t('assessmentDisproof')}<textarea name="disproof" defaultValue={plan?.disproof} required maxLength={4000} /></label>
    <label>{t('assessmentObservationPoints')}<textarea name="observations" defaultValue={plan?.observations.join('\n')} required maxLength={6000} /></label>
    <label>{t('assessmentPrerequisite')}<select name="prerequisite" defaultValue={plan?.prerequisite ?? 'unknown'}>
      <option value="unknown">{t('assessmentUnknown')}</option><option value="satisfied">{t('assessmentSatisfied')}</option>
      <option value="missing">{t('assessmentMissing')}</option></select></label>
    <label>{t('assessmentReferences')}<textarea name="references" defaultValue={plan?.references.join('\n')} maxLength={4000} /></label>
    <label>{t('assessmentSourceRisk')}<input name="risk" defaultValue={plan?.sourceRisk} maxLength={4000} /></label>
    <button type="submit" disabled={busy}>{t('assessmentConfirmPlan')}</button>
  </form>
}

export function AssessmentQuestionForm({ t, send, busy, knowledgeId, terms, replaces }: {
  t: TranslateNS<'course'>
  send: AssessmentSend
  busy: boolean
  knowledgeId: string
  terms: readonly AssessmentTerm[]
  replaces?: string | undefined
}) {
  const [kind, setKind] = useState<AssessmentQuestionDraft['rule']['kind']>('choice')
  function save(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const element = event.currentTarget
    const form = new FormData(element)
    const options = kind === 'choice' ? lines(input(form, 'options')).map((label, index) => ({ id: String.fromCharCode(65 + index), label })) : []
    const unit = input(form, 'unit')
    const conversions = Object.fromEntries(lines(input(form, 'conversions')).flatMap((line) => {
      const split = line.indexOf('=')
      return split < 1 ? [] : [[line.slice(0, split).trim(), line.slice(split + 1).trim()]]
    }))
    const misconceptions = Object.fromEntries(options.flatMap((option) => {
      const value = input(form, `mc-${option.id}`)
      return value === '' ? [] : [[option.id, value]]
    }))
    const rule: AssessmentQuestionDraft['rule'] = kind === 'choice' ? { kind, correct: input(form, 'correct').toUpperCase(), misconceptions }
      : kind === 'number' ? { kind, expected: input(form, 'expected'), tolerance: input(form, 'tolerance'),
        toleranceKind: input(form, 'toleranceKind') === 'relative' ? 'relative' : 'absolute',
        ...(unit === '' ? {} : { unit, conversions }) }
        : { kind, points: lines(input(form, 'points')) }
    void send({ kind: 'add-question', knowledgeId, ...(replaces === undefined ? {} : { replaces }), draft: {
      title: input(form, 'title'), prompt: input(form, 'prompt'), options, rule, representation: input(form, 'representation'),
      family: input(form, 'family'), source: input(form, 'source') || knowledgeId, rationale: input(form, 'rationale'),
      requiresReason: flag(form, 'requiresReason'), transfer: flag(form, 'transfer'),
    } }).then((result) => { if (result !== undefined) element.reset() })
  }
  return <form className={css.form} onSubmit={save}>
    <p className={css.muted}>{t('assessmentAuthorExposure')}</p>
    <label>{t('assessmentQuestionTitle')}<input name="title" required maxLength={180} /></label>
    <label>{t('assessmentQuestionText')}<textarea name="prompt" required maxLength={4000} /></label>
    <label>{t('assessmentQuestionKind')}<select value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
      <option value="choice">{t('assessmentChoice')}</option><option value="number">{t('assessmentNumeric')}</option>
      <option value="open">{t('assessmentOpenAnswer')}</option></select></label>
    {kind === 'choice' && <>
      <label>{t('assessmentOptions')}<textarea name="options" required maxLength={6000} /></label>
      <label>{t('assessmentCorrectOption')}<input name="correct" required pattern="[A-Fa-f]" maxLength={1} /></label>
      {terms.length > 0 && <div className={css.actions}>{['A', 'B', 'C', 'D', 'E', 'F'].map(option => <label key={option}>{option} · {t('assessmentWrongOptionTag')}
        <select name={`mc-${option}`}><option value="">—</option>{terms.map(term => <option key={term.id} value={term.id}>{term.title}</option>)}</select></label>)}</div>}
    </>}
    {kind === 'number' && <>
      <div className={css.actions}>
        <label>{t('assessmentExpected')}<input name="expected" required maxLength={180} /></label>
        <label>{t('assessmentUnit')}<input name="unit" maxLength={180} /></label>
        <label>{t('assessmentTolerance')}<input name="tolerance" required defaultValue="0" maxLength={180} /></label>
        <label>{t('assessmentToleranceMode')}<select name="toleranceKind"><option value="absolute">{t('assessmentAbsolute')}</option>
          <option value="relative">{t('assessmentRelative')}</option></select></label>
      </div>
      <label>{t('assessmentConversions')}<textarea name="conversions" placeholder="cm=0.01" maxLength={1000} /></label>
    </>}
    {kind === 'open' && <label>{t('assessmentObservationPoints')}<textarea name="points" required maxLength={6000} /></label>}
    <div className={css.actions}>
      <label>{t('assessmentRepresentation')}<input name="representation" required maxLength={180} /></label>
      <label>{t('assessmentFamily')}<input name="family" required maxLength={180} /></label>
    </div>
    <label>{t('assessmentReferences')}<input name="source" defaultValue={knowledgeId} maxLength={180} /></label>
    <label>{t('assessmentRationale')}<textarea name="rationale" required maxLength={4000} /></label>
    <label className={css.check}><input type="checkbox" name="requiresReason" />{t('assessmentReasonRequired')}</label>
    <label className={css.check}><input type="checkbox" name="transfer" />{t('assessmentTransfer')}</label>
    <button type="submit" disabled={busy}>{t(replaces === undefined ? 'assessmentAddQuestion' : 'assessmentSaveVersion')}</button>
  </form>
}

export function AssessmentQuestionReview({ t, send, busy, knowledgeId, question }: {
  t: TranslateNS<'course'>
  send: AssessmentSend
  busy: boolean
  knowledgeId: string
  question: AssessmentQuestionView
}) {
  const [details, setDetails] = useState<AssessmentQuestionDraft>()
  const status = { pending: 'assessmentPending', passed: 'assessmentPassed', provisional: 'assessmentProvisional',
    rejected: 'assessmentRejected', withdrawn: 'assessmentWithdrawn' } as const
  return <details className={css.stage}>
    <summary>{question.title} · {t(status[question.status])}</summary>
    <p className={css.muted}>{t(question.blind === 'independent' ? 'assessmentBlindPassed'
      : question.blind === 'disagreement' ? 'assessmentBlindConflict'
        : question.kind === 'open' ? 'assessmentOpenPractice' : question.blind === 'unavailable' || question.status === 'provisional'
          ? 'assessmentBlindUnavailable' : 'assessmentBlindPending')}</p>
    <div className={css.actions}>
      {question.kind !== 'open' && question.status !== 'passed' && question.status !== 'withdrawn' &&
        <button type="button" disabled={busy} onClick={() => { void send({ kind: 'blind-review', knowledgeId, questionId: question.id }) }}>
          {t('assessmentBlindReview')}</button>}
      <button type="button" disabled={busy} onClick={() => {
        if (details !== undefined) { setDetails(undefined); return }
        void send({ kind: 'inspect-question', knowledgeId, questionId: question.id }).then((result) => { setDetails(result?.review?.question) })
      }}>{t(details === undefined ? 'assessmentInspectExposure' : 'assessmentHideDraft')}</button>
    </div>
    {details !== undefined && <div className={css.draft}>
      <strong>{details.title}</strong><p>{details.prompt}</p>
      {details.options.map(option => <p key={option.id}>{option.id}. {option.label}</p>)}
      <p>{t('assessmentRationale')} · {details.rationale}</p>
      <p>{t('assessmentExpected')} · {details.rule.kind === 'choice' ? details.rule.correct : details.rule.kind === 'number'
        ? `${details.rule.expected} ${details.rule.unit ?? ''}` : details.rule.points.join('、')}</p>
    </div>}
    <details className={css.stage}>
      <summary>{t('assessmentNewVersion')}</summary>
      <AssessmentQuestionForm t={t} send={send} busy={busy} knowledgeId={knowledgeId} terms={[]} replaces={question.id} />
    </details>
    {question.status !== 'withdrawn' && <form className={css.form} onSubmit={(event) => {
      event.preventDefault()
      void send({ kind: 'invalidate-question', questionId: question.id, reason: input(new FormData(event.currentTarget), 'reason') })
    }}>
      <label>{t('assessmentRetireReason')}<input name="reason" required maxLength={4000} /></label>
      <button type="submit" disabled={busy}>{t('assessmentWithdrawn')}</button>
    </form>}
  </details>
}

export function AssessmentTermForm({ t, send, busy, terms }: { t: TranslateNS<'course'>; send: AssessmentSend; busy: boolean; terms: readonly AssessmentTerm[] }) {
  return <details className={css.stage}>
    <summary>{t('assessmentMCTerms')}</summary>
    <p className={css.muted}>{t('assessmentTermHelp')}</p>
    <form className={css.form} onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const items = lines(input(form, 'terms')).map((row) => {
        const [id = '', title = '', definition = '', example = '', distinction = ''] = row.split('|').map(item => item.trim())
        return { id, title, definition, example, distinction }
      })
      void send({ kind: 'confirm-terms', reviewer: input(form, 'reviewer'), terms: items })
    }}>
      <label>{t('assessmentTermEditor')}<input name="reviewer" required maxLength={180} /></label>
      <label>{t('assessmentMCFormat')}<textarea name="terms" maxLength={10_000} defaultValue={terms.map(term =>
        [term.id, term.title, term.definition, term.example, term.distinction].join('|')).join('\n')} /></label>
      <button type="submit" disabled={busy}>{t('assessmentConfirmTerms')}</button>
    </form>
  </details>
}
