/** Course assessment state transitions. All mutations run against the current SQLite revision. */
import { randomUUID } from 'node:crypto'
import type { AssessmentCommandResult, AssessmentQuestionDraft } from '@deepseek-ai/dsh-util-course-document'
import { AssessmentError, assessmentDigest, type AssessmentLedger, type AttemptRecord, type EvidenceRecord,
  type PrivateQuestion, type QuestionCheck, type RoundRecord, type TargetRecord } from './course-assessment-store.ts'
import { assessmentAdmission, type AssessmentCourse } from './course-assessment-source.ts'
import { assessmentNumber, gradeAssessment, replayAssessment, settleAssessment } from './course-assessment-rules.ts'
import type { assessmentEnvelope } from './course-assessment-schema.ts'
import type { z } from 'zod'
import { addAssessmentGold } from './course-assessment-audit.ts'

export type AssessmentAction = z.infer<typeof assessmentEnvelope>['command']
export type CommandData = {
  readonly author?: string
  readonly candidates?: readonly AssessmentQuestionDraft[]
  readonly plan?: Omit<NonNullable<TargetRecord['plan']>, 'requiredQuestions'>
  readonly exercises?: TargetRecord['evidence']
  readonly blind?: QuestionCheck
  readonly candidateChecks?: readonly QuestionCheck[]
}
const time = (): string => new Date().toISOString()
const normalized = (value: string): string => value.normalize('NFC').replace(/\s+/gu, '').toLowerCase()

export function currentRound(state: AssessmentLedger): RoundRecord | undefined {
  return state.rounds.find(item => item.id === state.currentRound)
}
export function activeAttempt(round: RoundRecord): AttemptRecord | undefined {
  return round.attempts.find(item => item.id === round.currentAttempt)
}
export function requireRound(state: AssessmentLedger): RoundRecord {
  const round = currentRound(state)
  if (round === undefined) throw new AssessmentError('ASSESSMENT_SCOPE_REQUIRED', '请先确认检测范围')
  return round
}
export function requireTarget(round: RoundRecord, knowledgeId: string): TargetRecord {
  const target = round.targets.find(item => item.id === knowledgeId)
  if (target === undefined) throw new AssessmentError('ASSESSMENT_SCOPE_REQUIRED', '此知识块不在当前检测范围内')
  return target
}
export function requireAttempt(round: RoundRecord, id: string): AttemptRecord {
  const attempt = round.attempts.find(item => item.id === id)
  if (attempt === undefined) throw new AssessmentError('ASSESSMENT_SCOPE_REQUIRED', '作答记录不属于当前轮次')
  return attempt
}
export function requireQuestion(state: AssessmentLedger, target: TargetRecord, id: string): PrivateQuestion {
  const question = state.questions.find(item => item.id === id && item.knowledgeId === target.id && item.basis === target.basis)
  if (question === undefined) throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '题目不属于当前知识块和课程版本')
  return question
}
export function assertAssessmentSource(course: AssessmentCourse, target: TargetRecord): void {
  if (!course.sources.some(item => item.id === target.id && item.basis === target.basis))
    throw new AssessmentError('ASSESSMENT_SCOPE_STALE', '此知识块或其前置已变化，请结束旧轮后重新确认范围')
}

function pending(round: RoundRecord): boolean {
  const attempt = activeAttempt(round)
  return attempt !== undefined && attempt.status !== 'finished'
}

function setScope(state: AssessmentLedger, course: AssessmentCourse, action: Extract<AssessmentAction, { kind: 'confirm-scope' }>): void {
  const previous = currentRound(state)
  if (previous !== undefined && previous.phase !== 'frozen' && previous.phase !== 'intervened')
    throw new AssessmentError('ASSESSMENT_ROUND_ACTIVE', '请先结束当前检测轮')
  if (action.sourceVersion !== undefined && action.sourceVersion !== course.version)
    throw new AssessmentError('ASSESSMENT_SCOPE_STALE', '原文版本已变化，请重新选择知识块')
  const admission = assessmentAdmission(course)
  if (admission.status === 'blocked' || (course.delivery !== 'accepted' && !action.confirmDelivery))
    throw new AssessmentError('ASSESSMENT_ADMISSION', admission.reasons.join('。') || '需核实交付身份')
  const selected = course.sources.find(item => item.id === action.selected)
  const scope = action.scope === 'knowledge' ? course.sources.filter(item => item.id === selected?.id)
    : action.scope === 'selection' ? course.sources.filter(item => action.selectedIds?.includes(item.id))
      : action.scope === 'chapter' ? course.sources.filter(item => item.chapter === selected?.chapter)
        : action.scope === 'core' ? course.sources.filter(item => item.core)
          : action.scope === 'remaining' ? course.sources.filter(item => previous?.remaining.includes(item.id)) : [...course.sources]
  if (scope.length === 0 || (action.scope === 'selection' && scope.length !== new Set(action.selectedIds ?? []).size))
    throw new AssessmentError('ASSESSMENT_SCOPE_REQUIRED', '没有可确认的知识块，或候选已变化')
  const prioritized = [...scope.filter(item => item.core), ...scope.filter(item => !item.core)]
  const ordered: typeof scope = []
  const visited = new Set<string>()
  const byId = new Map(prioritized.map(item => [item.id, item]))
  function add(item: (typeof scope)[number]): void {
    if (visited.has(item.id)) return
    visited.add(item.id)
    for (const id of item.prerequisites) { const preceding = byId.get(id); if (preceding !== undefined) add(preceding) }
    ordered.push(item)
  }
  for (const item of prioritized) add(item)
  const round: RoundRecord = { id: randomUUID(), ordinal: state.rounds.length + 1, mode: action.mode,
    admission: admission.status, basis: course.basis, createdAt: time(), targets: ordered.slice(0, 8).map((item) => {
      const known = state.questions.find(question => question.knowledgeId === item.id && question.publicPath !== undefined)?.publicPath
      const prepared = state.rounds.flatMap(round => round.targets).findLast(target => target.id === item.id
        && target.basis === item.basis && target.plan !== undefined && target.preparedQuestionIds !== undefined)
      return { ...item, ...(known === undefined ? {} : { directory: known.slice(0, known.lastIndexOf('/')) }),
        ...(prepared?.plan === undefined ? {} : { plan: prepared.plan, preparedQuestionIds: [...prepared.preparedQuestionIds ?? []],
          evidence: prepared.evidence }) }
    }),
    remaining: ordered.slice(8).map(item => item.id), phase: 'scoped', attempts: [] }
  state.rounds.push(round)
  state.currentRound = round.id
}

export function validateDraft(state: AssessmentLedger, target: TargetRecord, draft: AssessmentQuestionDraft): AssessmentQuestionDraft {
  const rule = draft.rule
  if (rule.kind === 'choice') {
    if (draft.options.length < 2 || new Set(draft.options.map(item => item.id)).size !== draft.options.length
      || new Set(draft.options.map(item => normalized(item.label))).size !== draft.options.length
      || !draft.options.some(item => item.id === rule.correct))
      throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '请提供至少两个不同选项以及唯一有效的答案')
    const known = new Set(state.terms.at(-1)?.items.map(term => term.id) ?? [])
    if (Object.entries(rule.misconceptions ?? {}).some(([option, term]) => option === rule.correct
      || !draft.options.some(item => item.id === option) || !known.has(term)))
      throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '错项只能绑定已确认的 MC 词条')
  } else if (draft.options.length > 0) throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '仅单选题可添加选项')
  if (rule.kind === 'number') {
    const tolerance = assessmentNumber(rule.tolerance)
    if (assessmentNumber(rule.expected) === undefined || tolerance === undefined || tolerance[0] < 0n
      || Object.values(rule.conversions ?? {}).some(value => (assessmentNumber(value)?.[0] ?? 0n) <= 0n)
      || (rule.unit === undefined && Object.keys(rule.conversions ?? {}).length > 0))
      throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '数值题需要有效的值、非负容差与明确单位换算')
  }
  const mapped = draft.source === target.id || target.evidence.some(item => draft.source === item.anchor.replace(/^\^/u, ''))
  if (!mapped) throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '题目引用了无法核实的知识或练习锚点')
  return draft
}

export function assessmentQuestionSignature(draft: AssessmentQuestionDraft): string {
  return assessmentDigest([normalized(draft.prompt), ...draft.options.map(item => normalized(item.label)).sort()].join('\n'))
}

function addQuestion(state: AssessmentLedger, round: RoundRecord, target: TargetRecord, draft: AssessmentQuestionDraft,
  author?: string, replaces?: string, exposure?: 'authoring' | 'import', blind?: QuestionCheck): PrivateQuestion {
  const checked = validateDraft(state, target, draft)
  const prior = replaces === undefined ? undefined : requireQuestion(state, target, replaces)
  if (state.questions.some(item => item.knowledgeId === target.id && item.basis === target.basis
    && item.id !== replaces && assessmentQuestionSignature(item) === assessmentQuestionSignature(checked) && item.status !== 'withdrawn'))
    throw new AssessmentError('ASSESSMENT_DUPLICATE_QUESTION', '这道题的题面及选项已存在')
  const current = state.questions.filter(item => item.knowledgeId === target.id && item.roundId === round.id)
  const number = prior?.number ?? Math.max(0, ...current.map(item => item.number)) + 1
  const version = (prior?.version ?? 0) + 1
  const stable = prior?.id.split('@')[0] ?? `Q-${target.id.slice(2)}-R${round.ordinal}-${String(number).padStart(2, '0')}`
  const id = `${stable}@${version}`
  if (state.questions.some(item => item.id === id)) throw new AssessmentError('ASSESSMENT_REVISION_CONFLICT', '此题已有一个更晚版本')
  const question: PrivateQuestion = { ...checked, id, number, version, knowledgeId: target.id, basis: target.basis, roundId: round.id,
    terms: state.terms.at(-1)?.items ?? [], ...(author === undefined ? {} : { author }), createdAt: time(),
    ...(prior === undefined ? {} : { supersedes: prior.id }), publicPath: `${target.directory}/${stable}-v${version}.md`,
    status: exposure === undefined ? statusForCheck(blind) : 'provisional', ...(blind === undefined ? {} : { blind }) }
  state.questions.push(question)
  if (exposure !== undefined) state.exposed.push({ questionId: id, time: time(), via: exposure })
  return question
}

function statusForCheck(check: QuestionCheck | undefined): PrivateQuestion['status'] {
  if (check === undefined) return 'pending'
  if (check.status === 'independent') return 'passed'
  return check.status === 'disagreement' ? 'rejected' : 'provisional'
}

function verifyPlan(state: AssessmentLedger, course: AssessmentCourse, target: TargetRecord,
  input: NonNullable<TargetRecord['plan']>): NonNullable<TargetRecord['plan']> {
  const mastery = replayAssessment(state, new Map(course.sources.map(item => [item.id, item.basis])))
  const prerequisites = target.prerequisites.every(id => (mastery.find(item => item.knowledgeId === id)?.level ?? 0) >= 2)
  const prerequisite = input.prerequisite === 'missing' ? 'missing' : prerequisites ? 'satisfied' : 'unknown'
  const { secondary, ...plan } = input
  return { ...plan, prerequisite, ...(secondary === undefined || secondary === plan.method ? {} : { secondary }) }
}

export function defaultAssessmentPlan(target: TargetRecord, questions: readonly AssessmentQuestionDraft[]): NonNullable<TargetRecord['plan']> {
  return { method: questions.some(question => question.rule.kind !== 'open') ? 'objective' : 'structured',
    goal: target.title, counterexample: '辨别适用条件或易混情形', disproof: '回答与知识块的定义、条件或过程冲突',
    observations: ['依据知识块回答并说明关键条件'], prerequisite: 'unknown', references: [target.id], requiredQuestions: questions.length }
}

function includeManualQuestion(state: AssessmentLedger, course: AssessmentCourse, target: TargetRecord, question: PrivateQuestion): void {
  if (target.preparedQuestionIds !== undefined)
    target.preparedQuestionIds = [...target.preparedQuestionIds.filter(id => id !== question.supersedes), question.id]
  target.plan ??= verifyPlan(state, course, target, defaultAssessmentPlan(target, [question]))
  delete target.insufficient
}

function hasBeenSeen(state: AssessmentLedger, question: PrivateQuestion): boolean {
  const signature = assessmentQuestionSignature(question)
  const stableId = question.id.split('@')[0]
  const related = new Set(state.questions.filter(item => item.id.split('@')[0] === stableId
    || item.knowledgeId === question.knowledgeId && assessmentQuestionSignature(item) === signature).map(item => item.id))
  return state.exposed.some(item => related.has(item.questionId))
}

function startAttempt(state: AssessmentLedger, course: AssessmentCourse, round: RoundRecord, target: TargetRecord,
  action: Extract<AssessmentAction, { kind: 'start-attempt' | 'schedule-recheck' }>): void {
  if (pending(round)) throw new AssessmentError('ASSESSMENT_ROUND_ACTIVE', '请先完成或结束现有作答')
  const recheck = action.kind === 'schedule-recheck'
  if (recheck && (round.phase !== 'frozen' && round.phase !== 'intervened')
    || !recheck && (round.phase !== 'scoped' && round.phase !== 'probing'))
    throw new AssessmentError('ASSESSMENT_PHASE', '当前阶段不能开始此类作答')
  if (!recheck && round.attempts.some(item => item.knowledgeId === target.id))
    throw new AssessmentError('ASSESSMENT_PHASE', '此知识块已有原答，请冻结后发起复测')
  assertAssessmentSource(course, target)
  const bank = new Map(state.questions.filter(item => item.knowledgeId === target.id && item.basis === target.basis
    && (item.status === 'passed' || item.status === 'provisional')).map(item => [item.id, item]))
  const ids = target.preparedQuestionIds ?? [...bank.keys()]
  const available = ids.flatMap((id) => {
    const question = bank.get(id)
    return question === undefined ? [] : [{ question, seen: hasBeenSeen(state, question) }]
  })
  const unseen = available.filter(item => !item.seen)
  const chosen = recheck
    ? unseen.length === 0 && action.allowSeen ? available : unseen
    : round.mode === 'closed' ? unseen : available
  if (chosen.length === 0) throw new AssessmentError('ASSESSMENT_NO_ELIGIBLE_QUESTION', '当前没有可发放的题目，请先生成一套可用题目')
  const plan = verifyPlan(state, course, target, { ...(target.plan ?? defaultAssessmentPlan(target, chosen.map(item => item.question))),
    requiredQuestions: chosen.length })
  const objective = chosen.filter(item => item.question.rule.kind !== 'open')
  const reviewable = objective.length > 0 ? objective : chosen
  const approved = reviewable.every(item => item.question.status === 'passed' && !item.seen)
  const formal = round.mode === 'closed' && assessmentAdmission(course).status === 'formal' && target.canonical && approved
  const attempt: AttemptRecord = { id: randomUUID(), knowledgeId: target.id, basis: target.basis, plan, ruleVersion: 2,
    questionIds: chosen.map(item => item.question.id), recheck, ...(action.purpose === undefined ? {} : { purpose: action.purpose }),
    formal, ...(formal ? {} : { limitation: '当前作答受准入、题目审核、曝光或开卷条件限制，仅保留学习观察' }),
    createdAt: time(), releases: [], status: 'ready', interruptions: [] }
  round.attempts.push(attempt)
  round.currentAttempt = attempt.id
  round.phase = recheck ? 'recheck' : 'probing'
}

function settle(state: AssessmentLedger, round: RoundRecord, attempt: AttemptRecord): void {
  if (attempt.evidenceId !== undefined) return
  const item = settleAssessment(attempt, state.questions, {
    id: randomUUID(), roundId: round.id, title: requireTarget(round, attempt.knowledgeId).title, time: time(),
  })
  state.evidence.push(item)
  attempt.evidenceId = item.id
}

function insufficient(state: AssessmentLedger, round: RoundRecord, target: TargetRecord, reason: string): void {
  if (state.evidence.some(item => item.roundId === round.id && item.knowledgeId === target.id)) return
  const item: EvidenceRecord = { id: randomUUID(), roundId: round.id, knowledgeId: target.id, title: target.title,
    basis: target.basis, time: time(), ruleVersion: 1, result: 'insufficient', reason, next: '补齐判据或题目后再检测',
    risk: false, representations: [], families: [], transfer: false, reversal: false, items: [] }
  state.evidence.push(item)
}

function freeze(state: AssessmentLedger, course: AssessmentCourse, round: RoundRecord, close: boolean): void {
  if (round.phase === 'frozen' || round.phase === 'intervened') return
  if (pending(round)) throw new AssessmentError('ASSESSMENT_ROUND_ACTIVE', '当前尝试仍有待答题，请先完成或结束')
  for (const target of round.targets) {
    const attempt = round.attempts.findLast(item => item.knowledgeId === target.id)
    if (attempt !== undefined && !course.sources.some(item => item.id === target.id && item.basis === target.basis)) {
      if (!close) assertAssessmentSource(course, target)
      insufficient(state, round, target, '知识来源发生变化，旧原答保留在历史中')
      continue
    }
    if (attempt !== undefined) settle(state, round, attempt)
    else if (target.insufficient !== undefined || close) insufficient(state, round, target, target.insufficient ?? '学习者结束了尚未施测的知识块')
  }
  round.phase = 'frozen'
}

function protectReviews(round: RoundRecord): void {
  if (pending(round)) throw new AssessmentError('ASSESSMENT_PHASE', '完成当前作答后才能打开审题或审核资料')
}

/** Apply only business commands whose asynchronous inputs have already been verified. */
export function applyAssessment(state: AssessmentLedger, course: AssessmentCourse, action: AssessmentAction,
  data: CommandData = {}): Omit<AssessmentCommandResult, 'revision'> {
  if (action.kind === 'confirm-scope') { setScope(state, course, action); return {} }
  if (action.kind === 'record-gold') {
    const round = currentRound(state)
    if (round !== undefined) protectReviews(round)
    addAssessmentGold(state, action.gold)
    return {}
  }
  if (action.kind === 'confirm-terms') {
    if (new Set(action.terms.map(item => item.id)).size !== action.terms.length) throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', 'MC 编号重复')
    state.terms.push({ version: (state.terms.at(-1)?.version ?? 0) + 1, reviewer: action.reviewer, items: action.terms, time: time() })
    return {}
  }
  if (action.kind === 'withdraw-evidence') {
    if (!state.evidence.some(item => item.id === action.evidenceId)) throw new AssessmentError('ASSESSMENT_SCOPE_REQUIRED', '找不到指定证据')
    if (!state.withdrawals.some(item => item.evidenceId === action.evidenceId))
      state.withdrawals.push({ evidenceId: action.evidenceId, reason: action.reason, time: time() })
    return {}
  }
  if (action.kind === 'invalidate-question') {
    const question = state.questions.find(item => item.id === action.questionId)
    if (question === undefined) throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '找不到指定题目')
    question.status = 'withdrawn'
    for (const item of state.evidence.filter(evidence => evidence.items.some(row => row.questionId === question.id)))
      if (!state.withdrawals.some(entry => entry.evidenceId === item.id))
        state.withdrawals.push({ evidenceId: item.id, reason: action.reason, time: time() })
    return {}
  }
  const round = requireRound(state)
  if (action.kind === 'freeze-round' || action.kind === 'close-round') { freeze(state, course, round, action.kind === 'close-round'); return {} }
  if ('attemptId' in action) {
    const attempt = requireAttempt(round, action.attemptId)
    const target = requireTarget(round, attempt.knowledgeId)
    if (action.kind === 'review-answer') {
      const release = attempt.releases.find(item => item.id === action.releaseId)
      if (attempt.status !== 'finished' || attempt.evidenceId !== undefined || release?.answer === undefined)
        throw new AssessmentError('ASSESSMENT_PHASE', '独立复核仅在交卷后、证据冻结前登记')
      release.review = { reviewer: action.reviewer, coverage: action.coverage, supports: action.supports, note: action.note, time: time() }
      return {}
    }
    if (round.currentAttempt !== attempt.id || attempt.status === 'finished') throw new AssessmentError('ASSESSMENT_PHASE', '作答已结束或已切换')
    if (action.kind === 'finish-attempt') { attempt.status = 'finished'; attempt.finishedAt = time(); return {} }
    if (action.kind === 'pause-attempt') { attempt.status = 'paused'; attempt.interruptions.push({ at: time(), status: 'paused' }); return {} }
    assertAssessmentSource(course, target)
    if (action.kind === 'resume-attempt') {
      if (attempt.status !== 'paused') throw new AssessmentError('ASSESSMENT_PHASE', '当前尝试没有暂停')
      attempt.status = attempt.releases.some(item => item.answer === undefined || item.followup === 'pending') ? 'answering' : 'ready'
      attempt.interruptions.push({ at: time(), status: 'resumed' })
      return {}
    }
    if (action.kind === 'release-question') {
      if (attempt.status !== 'ready') throw new AssessmentError('ASSESSMENT_PHASE', '请先提交当前题目或继续暂停作答')
      const questionId = attempt.questionIds[attempt.releases.length]
      const question = questionId === undefined ? undefined : state.questions.find(item => item.id === questionId)
      if (question === undefined || question.status === 'withdrawn' || question.status === 'rejected')
        throw new AssessmentError('ASSESSMENT_NO_ELIGIBLE_QUESTION', '当前题目已不可发放，请结束尝试后复核题池')
      const issuedAt = time()
      const seenBefore = hasBeenSeen(state, question)
      attempt.releases.push({ id: randomUUID(), questionId: question.id, issuedAt, seenBefore })
      state.exposed.push({ questionId: question.id, via: 'delivery', time: issuedAt })
      attempt.status = 'answering'
      return {}
    }
    if (action.kind === 'submit-observation') {
      const release = attempt.releases.at(-1)
      if (attempt.status !== 'answering' || release?.id !== action.releaseId || release.followup !== 'pending')
        throw new AssessmentError('ASSESSMENT_OPERATION_CONFLICT', '这条补充说明已提交或不是当前题目')
      if (!action.skipped && action.text.trim() === '') throw new AssessmentError('ASSESSMENT_ANSWER_INVALID', '请填写依据或选择跳过')
      release.observation = { text: action.skipped ? '' : action.text, skipped: action.skipped, time: time() }
      release.followup = 'settled'
      attempt.status = 'ready'
      return {}
    }
    if (action.kind === 'submit-answer') {
      const release = attempt.releases.at(-1)
      if (attempt.status !== 'answering' || release?.id !== action.releaseId || release.answer !== undefined)
        throw new AssessmentError('ASSESSMENT_OPERATION_CONFLICT', '题次已提交或不是当前题目')
      const question = state.questions.find(item => item.id === release.questionId)
      if (question === undefined) throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '题目版本已缺失')
      if (!action.skipped && (action.answer.trim() === '' || question.rule.kind === 'choice' && !question.options.some(item => item.id === action.answer)))
        throw new AssessmentError('ASSESSMENT_ANSWER_INVALID', '请填写原答或选择跳过')
      release.answer = { raw: action.skipped ? '' : action.answer, skipped: action.skipped, confidence: action.confidence,
        ...(action.reason === undefined ? {} : { reason: action.reason }), ...(action.block === undefined ? {} : { block: action.block }),
        help: action.help, time: time() }
      const verdict = gradeAssessment(question.rule, release.answer)
      const dialogue = attempt.plan.method === 'dialogue' && question.rule.kind === 'open'
      const needsReason = question.rule.kind !== 'open' && !action.reason?.trim() && (question.requiresReason
        || (verdict === 'correct' && action.confidence === 'low') || (verdict === 'incorrect' && action.confidence === 'high'))
      if (!action.skipped && (dialogue || needsReason)) release.followup = 'pending'
      attempt.status = release.followup === 'pending' ? 'answering' : 'ready'
      return {}
    }
  }
  if ('knowledgeId' in action) {
    const target = requireTarget(round, action.knowledgeId)
    assertAssessmentSource(course, target)
    if (action.kind === 'start-attempt' || action.kind === 'schedule-recheck') { startAttempt(state, course, round, target, action); return {} }
    protectReviews(round)
    if (action.kind === 'mark-insufficient') { target.insufficient = action.reason; return {} }
    if (action.kind === 'review-plan') {
      if (target.plan === undefined) throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '请先生成或添加题目')
      target.plan = verifyPlan(state, course, target, { ...target.plan, sourceRisk: undefined, ...action.plan })
      delete target.insufficient
      return {}
    }
    if (action.kind === 'add-question') {
      includeManualQuestion(state, course, target, addQuestion(state, round, target, action.draft, undefined, action.replaces, 'authoring'))
      return {}
    }
    if (action.kind === 'prepare-questions' || action.kind === 'import-question') {
      if (data.candidates === undefined) throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '没有可保存的候选题')
      if (data.exercises !== undefined) target.evidence = data.exercises
      const exposure = action.kind === 'import-question' ? 'import' : undefined
      const saved = data.candidates.map((draft, index) =>
        addQuestion(state, round, target, draft, data.author, undefined, exposure, data.candidateChecks?.[index]))
      if (action.kind === 'import-question') {
        for (const item of saved) includeManualQuestion(state, course, target, item)
      } else if (data.plan !== undefined) {
        const usable = saved.filter(item => item.status === 'passed' || item.status === 'provisional')
        if (usable.length > 0) {
          target.preparedQuestionIds = saved.map(item => item.id)
          target.plan = verifyPlan(state, course, target, { ...data.plan, requiredQuestions: usable.length })
          delete target.insufficient
        }
      }
      return {}
    }
    if ('questionId' in action) {
      const question = requireQuestion(state, target, action.questionId)
      if (action.kind === 'inspect-question') {
        state.exposed.push({ questionId: question.id, via: 'inspection', time: time() })
        const draft = { title: question.title, prompt: question.prompt, options: question.options, rule: question.rule,
          representation: question.representation, family: question.family, source: question.source, rationale: question.rationale,
          requiresReason: question.requiresReason, transfer: question.transfer }
        return { review: { question: draft, exposed: true } }
      }
      if (action.kind === 'blind-review' && data.blind !== undefined) {
        if (question.status === 'withdrawn') throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '题目已停用')
        question.blind = data.blind
        question.status = statusForCheck(data.blind)
        return {}
      }
    }
  }
  throw new AssessmentError('ASSESSMENT_COMMAND', '当前检测动作无法执行', 400)
}
