/** Authenticated assessment commands, source validation, and safe UI projections. */
import type { Context } from '@deepseek-ai/cordis'
import type { DatabaseSync } from 'node:sqlite'
import {
  COURSE_ASSESSMENT_DIRECTORY, type AssessmentAttemptView, type AssessmentCommandResult, type AssessmentPromptView,
  type AssessmentPreparationReply, type AssessmentQuestionDraft, type AssessmentView, type CourseFileContent,
} from '@deepseek-ai/dsh-util-course-document'
import type { CourseLibrary } from './course-library.ts'
import {
  AssessmentError, assessmentReceipt, commandDigest, commitAssessment, emptyAssessment, openAssessment, readAssessment,
  type AssessmentLedger, type AttemptRecord, type PublicationRecord, type QuestionCheck, type RoundRecord,
} from './course-assessment-store.ts'
import { assessmentDraftSchema, assessmentEnvelope } from './course-assessment-schema.ts'
import { assessmentAdmission, assessmentExercises, checkAssessmentEvidence, readAssessmentCourse, type AssessmentCourse } from './course-assessment-source.ts'
import {
  activeAttempt, applyAssessment, assertAssessmentSource, currentRound,
  requireAttempt, requireQuestion, requireRound, requireTarget,
  type AssessmentAction, type CommandData,
} from './course-assessment-round.ts'
import { replayAssessment } from './course-assessment-rules.ts'
import { assessmentAuditReport, assessmentLedgerFiles } from './course-assessment-audit.ts'
import { authorAssessment, blindAssessment } from './course-assessment-model.ts'
import { ASSESSMENT_FEEDBACK_PATH, previewAssessmentFeedback } from './course-assessment-feedback.ts'

function attemptedTargets(round: RoundRecord) {
  return round.targets.filter(target => round.attempts.some(attempt => attempt.knowledgeId === target.id))
}

function viewAttempt(state: AssessmentLedger, attempt: AttemptRecord): AssessmentAttemptView {
  const release = attempt.status === 'answering' ? attempt.releases.findLast(item => item.answer === undefined) : undefined
  const question = release === undefined ? undefined : state.questions.find(item => item.id === release.questionId)
  const followup = attempt.status === 'answering' ? attempt.releases.findLast(item => item.followup === 'pending') : undefined
  const followupQuestion = followup === undefined ? undefined : state.questions.find(item => item.id === followup.questionId)
  const dialogue = attempt.plan.method === 'dialogue' && followupQuestion?.rule.kind === 'open'
    ? { answer: followup?.answer?.raw ?? '', prompt: followupQuestion.rule.followup ?? '请举一个具体的例子，并说明它满足哪个关键条件。' }
    : undefined
  let next: AssessmentPromptView | undefined
  if (release !== undefined && question !== undefined && question.status !== 'withdrawn' && question.status !== 'rejected') {
    next = { releaseId: release.id, kind: question.rule.kind, prompt: question.prompt, options: question.options,
      ...(question.rule.kind === 'number' && question.rule.unit !== undefined ? { unit: question.rule.unit } : {}),
      requiresReason: question.rule.kind !== 'open' && question.requiresReason,
      ...(attempt.plan.method === 'dialogue' && question.rule.kind === 'open' ? { dialogue: true } : {}),
      ordinal: attempt.releases.indexOf(release) + 1, total: attempt.questionIds.length }
  }
  return { id: attempt.id, knowledgeId: attempt.knowledgeId, status: attempt.status, recheck: attempt.recheck, formal: attempt.formal,
    ...(attempt.limitation === undefined ? {} : { limitation: attempt.limitation }),
    completed: attempt.releases.filter(item => item.answer !== undefined).length, total: attempt.questionIds.length,
    ...(next === undefined ? {} : { next }),
    ...(followup === undefined ? {} : { followup: { releaseId: followup.id, ...(dialogue === undefined ? {} : { dialogue }) } }),
    review: attempt.status === 'finished' && attempt.evidenceId === undefined
      ? attempt.releases.flatMap(item => item.answer === undefined || item.answer.skipped ? [] : [{ id: item.id,
        answer: item.answer.raw, reason: [item.answer.reason, item.observation?.text].filter(Boolean).join('\n'),
        reviewed: item.review !== undefined }]) : [] }
}

function projectAssessment(course: AssessmentCourse, state: AssessmentLedger): AssessmentView {
  const round = currentRound(state)
  const active = round === undefined ? undefined : activeAttempt(round)
  const isolated = active?.formal === true && active.status !== 'finished'
  const preview = state.publications.findLast(item => (item.status === 'preview' || item.status === 'pending') && item.roundId === round?.id)
  const lastPublished = state.publications.findLast(item => item.status === 'published')?.publishedAt
  const sourceRefs = course.sources.map(({ id, title, chapter, path, anchor }) => ({ id, title, chapter, path, anchor }))
  return { revision: state.revision, admission: assessmentAdmission(course), knowledge: sourceRefs,
    questionFiles: state.questions.flatMap(item => item.publicPath === undefined ? []
      : [{ path: item.publicPath, knowledgeId: item.knowledgeId }]),
    ...(round === undefined ? {} : { round: { id: round.id, phase: round.phase, mode: round.mode, nextCount: round.remaining.length,
      ...(active === undefined ? {} : { attempt: viewAttempt(state, active) }),
      reviewAttempts: isolated ? [] : round.attempts.filter(attempt => attempt.status === 'finished' && attempt.evidenceId === undefined)
        .map(attempt => viewAttempt(state, attempt)),
      targets: round.targets.map(({ id, title, chapter, path, anchor, basis, plan, insufficient }) => ({ id, title, chapter, path, anchor,
        ...(plan === undefined || isolated ? {} : { plan }), ...(insufficient === undefined ? {} : { insufficient }),
        settled: round.attempts.some(item => item.knowledgeId === id && item.status === 'finished')
          || state.evidence.some(item => item.roundId === round.id && item.knowledgeId === id),
        questions: state.questions.filter(question => question.knowledgeId === id && question.basis === basis).map(question => ({
          id: question.id, version: question.version, title: question.id, kind: question.rule.kind, status: question.status,
          blind: question.blind?.status ?? 'none', ...(question.publicPath === undefined ? {} : { publicPath: question.publicPath }),
        })) })) } }),
    mastery: isolated ? [] : replayAssessment(state, new Map(course.sources.map(item => [item.id, item.basis]))),
    terms: isolated ? [] : state.terms.at(-1)?.items ?? [],
    ...(preview === undefined ? {} : { preview: { id: preview.id, path: preview.path, version: preview.version,
      markdown: preview.region, pending: preview.status === 'pending' } }), ...(lastPublished === undefined ? {} : { lastPublished }) }
}

interface Preparation {
  readonly operationId: string
  readonly revision: number
  readonly knowledgeId: string
  state: AssessmentPreparationReply | { readonly error: unknown }
}

export class CourseAssessmentService {
  private readonly jobs = new Map<string, Promise<AssessmentCommandResult>>()
  private readonly preparations = new Map<string, Preparation>()
  private readonly lifetime = new AbortController()
  constructor(private readonly ctx: Context, private readonly library: CourseLibrary) {}

  dispose(): void { this.lifetime.abort() }

  /** Start or inspect the same operation without holding the browser request open. */
  prepareRequest(courseId: string, input: unknown): AssessmentPreparationReply {
    this.lifetime.signal.throwIfAborted()
    const parsed = assessmentEnvelope.safeParse(input)
    if (!parsed.success || parsed.data.command.kind !== 'prepare-questions')
      throw new AssessmentError('ASSESSMENT_COMMAND', '备题请求字段不完整或无效', 400)
    const { operationId, expectedRevision, command } = parsed.data
    const current = this.preparations.get(courseId)
    if (current !== undefined) {
      const sameTarget = current.knowledgeId === command.knowledgeId && current.revision === expectedRevision
      if (current.operationId === operationId && !sameTarget)
        throw new AssessmentError('ASSESSMENT_OPERATION_CONFLICT', '备题请求已经用于其他内容')
      if (current.operationId === operationId || sameTarget && 'pending' in current.state && current.state.pending) {
        if ('error' in current.state) throw current.state.error
        return current.state
      }
      if ('pending' in current.state && current.state.pending)
        throw new AssessmentError('ASSESSMENT_PREPARATION_RUNNING', '本课程正在备题，完成后可以为另一个知识块出题')
    }
    const preparation: Preparation = { operationId, revision: expectedRevision, knowledgeId: command.knowledgeId, state: { pending: true } }
    this.preparations.set(courseId, preparation)
    const work = this.command(courseId, parsed.data, this.lifetime.signal)
    void work.then(
      (result) => { preparation.state = { pending: false, result } },
      (error: unknown) => { preparation.state = { error } },
    ).then(() => {
      setTimeout(() => {
        if (this.preparations.get(courseId) === preparation) this.preparations.delete(courseId)
      }, 300_000).unref()
    })
    return { pending: true }
  }

  private async database(courseId: string, writable: boolean): Promise<DatabaseSync | undefined> {
    const path = await this.library.assessmentDatabasePath(courseId, writable)
    return path === undefined ? undefined : openAssessment(path, courseId, writable)
  }

  private async state(courseId: string): Promise<AssessmentLedger> {
    const db = await this.database(courseId, false)
    if (db === undefined) return emptyAssessment(courseId)
    try { return readAssessment(db, courseId) } finally { db.close() }
  }

  /** Conditional study-workbench resource. Opening the page never starts an assessment. */
  async view(courseId: string, known: string) {
    const [course, state] = await Promise.all([readAssessmentCourse(this.library, courseId), this.state(courseId)])
    const revision = commandDigest([state.revision, course.version, course.delivery, course.basis, course.reasons])
    return known === revision ? { revision } : { revision, value: { assessment: projectAssessment(course, state) } }
  }

  async query(courseId: string, kind: string, knowledgeId: string, before: number) {
    const state = await this.state(courseId)
    const round = currentRound(state)
    const attempt = round === undefined ? undefined : activeAttempt(round)
    if (attempt?.formal === true && attempt.status !== 'finished')
      throw new AssessmentError('ASSESSMENT_PHASE', '当前在闭卷答题中，完成后可以查询历史')
    if (kind === 'report') return assessmentAuditReport(state)
    if (kind !== 'history') throw new AssessmentError('ASSESSMENT_COMMAND', '未知检测查询', 400)
    const upper = before === 0 ? state.evidence.length : Math.min(state.evidence.length, before)
    const start = Math.max(0, upper - 100)
    const withdrawals = new Map(state.withdrawals.map(item => [item.evidenceId, item.reason]))
    const course = await readAssessmentCourse(this.library, courseId)
    const basis = new Map(course.sources.map(item => [item.id, item.basis]))
    return { entries: state.evidence.slice(start, upper).filter(item => knowledgeId === '' || item.knowledgeId === knowledgeId).reverse()
      .map(({ id, roundId, knowledgeId, title, time, result, reason, next, basis: original, items }) => ({
        id, roundId, knowledgeId, title, time, result, reason, next, current: basis.get(knowledgeId) === original,
        withdrawn: withdrawals.get(id), questions: items.map(item => ({
          id: item.questionId, releaseId: item.releaseId, verdict: item.verdict, note: item.note, qualified: item.qualified,
        })),
      })), before: start }
  }

  /** Validate before creating a private ledger and serialize pending host work by course. */
  command(courseId: string, input: unknown, signal: AbortSignal): Promise<AssessmentCommandResult> {
    const parsed = assessmentEnvelope.safeParse(input)
    if (!parsed.success) return Promise.reject(new AssessmentError('ASSESSMENT_COMMAND', '检测请求字段不完整或无效', 400))
    const { operationId, expectedRevision, command } = parsed.data
    const previous = this.jobs.get(courseId)
    const pending = (previous?.catch(() => undefined) ?? Promise.resolve()).then(() =>
      this.execute(courseId, operationId, expectedRevision, command, signal))
    this.jobs.set(courseId, pending)
    const clear = (): void => { if (this.jobs.get(courseId) === pending) this.jobs.delete(courseId) }
    void pending.then(clear, clear)
    return pending
  }

  private async execute(courseId: string, id: string, revision: number, action: AssessmentAction,
    signal: AbortSignal): Promise<AssessmentCommandResult> {
    signal.throwIfAborted()
    const db = await this.database(courseId, true)
    if (db === undefined) throw new AssessmentError('ASSESSMENT_STORE_INVALID', '无法打开测验台账')
    try {
      const receipt = assessmentReceipt(db, id, commandDigest(action))
      if (receipt !== undefined) {
        if (action.kind === 'add-question' || action.kind === 'prepare-questions' || action.kind === 'import-question')
          await this.materialize(courseId, readAssessment(db, courseId), action.knowledgeId)
        return receipt
      }
      const state = readAssessment(db, courseId)
      const pending = state.publications.find(item => item.status === 'pending')
      if (action.kind === 'publish-feedback' && pending?.id === action.previewId)
        return await this.publish(db, courseId, id, revision, action, pending)
      if (state.revision !== revision) throw new AssessmentError('ASSESSMENT_REVISION_CONFLICT', '测验状态有更新，请刷新后重试')
      if (pending !== undefined && action.kind !== 'preview-feedback')
        throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '请先恢复或重新预览上次中断的反馈发布')
      if (action.kind === 'publish-feedback') return await this.publish(db, courseId, id, revision, action, pending)
      const course = await readAssessmentCourse(this.library, courseId)
      if (action.kind === 'export-ledgers') {
        const round = currentRound(state)
        const attempt = round === undefined ? undefined : activeAttempt(round)
        if (attempt !== undefined && attempt.status !== 'finished')
          throw new AssessmentError('ASSESSMENT_PHASE', '请先完成作答再导出私有台账')
        const files = assessmentLedgerFiles(state, new Map(course.sources.map(item => [item.id, item.basis])), assessmentAdmission(course))
        const path = await this.library.writeAssessmentExport(courseId, state.revision, id, files)
        return commitAssessment(db, courseId, id, revision, action, () => ({ exported: { path, files: Object.keys(files).length } }))
      }
      if (action.kind === 'preview-feedback') {
        const file = await this.feedback(courseId)
        if (pending !== undefined && file.text === pending.markdown && pending.operationId !== undefined)
          return await this.publish(db, courseId, pending.operationId, revision, { kind: 'publish-feedback', previewId: pending.id }, pending)
        for (const target of attemptedTargets(requireRound(state))) await checkAssessmentEvidence(this.library, courseId, target)
        return commitAssessment(db, courseId, id, revision, action, (current) => {
          const preview = previewAssessmentFeedback(current, course, requireRound(current), file)
          for (const item of current.publications) if (item.status === 'preview' || item.status === 'pending') item.status = 'expired'
          current.publications.push(preview)
          return {}
        })
      }
      const data = await this.prepare(courseId, course, state, action, signal)
      signal.throwIfAborted()
      const live = action.kind === 'prepare-questions' || action.kind === 'blind-review' ? await readAssessmentCourse(this.library, courseId) : course
      const result = commitAssessment(db, courseId, id, revision, action, current => applyAssessment(current, live, action, data))
      if (action.kind === 'add-question' || action.kind === 'prepare-questions' || action.kind === 'import-question')
        await this.materialize(courseId, readAssessment(db, courseId), action.knowledgeId)
      return result
    } finally { db.close() }
  }

  private async prepare(courseId: string, course: AssessmentCourse, state: AssessmentLedger, action: AssessmentAction,
    signal: AbortSignal): Promise<CommandData> {
    const round = currentRound(state)
    if (round === undefined) return {}
    if (action.kind === 'freeze-round' || action.kind === 'release-question'
      || action.kind === 'submit-answer' || action.kind === 'submit-observation' || action.kind === 'resume-attempt') {
      const target = 'attemptId' in action ? requireTarget(round, requireAttempt(round, action.attemptId).knowledgeId) : undefined
      const targets = target === undefined ? attemptedTargets(round) : [target]
      for (const item of targets) await checkAssessmentEvidence(this.library, courseId, item)
    }
    if (action.kind !== 'prepare-questions' && action.kind !== 'blind-review' && action.kind !== 'import-question') return {}
    const active = activeAttempt(round)
    if (active !== undefined && active.status !== 'finished') throw new AssessmentError('ASSESSMENT_PHASE', '完成当前作答后才能处理题池')
    const target = requireTarget(round, action.knowledgeId)
    assertAssessmentSource(course, target)
    await checkAssessmentEvidence(this.library, courseId, target)
    if (action.kind === 'blind-review') return { blind: await this.automaticCheck(courseId, target,
      requireQuestion(state, target, action.questionId), signal) }
    if (action.kind === 'import-question') {
      if (!action.path.startsWith(COURSE_ASSESSMENT_DIRECTORY + '/') || !action.path.startsWith(target.directory + '/'))
        throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '请选择当前知识块目录中的题目文件', 400)
      const file = await this.library.read(courseId, action.path)
      const match = /^\s*```(?:assessment-question|json)\s*\r?\n([\s\S]*?)\r?\n```\s*$/u.exec(file.text)
      let candidate: unknown
      if (match?.[1] !== undefined) {
        try { candidate = JSON.parse(match[1]) as unknown }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '题目文件的 JSON 无法解析', 400) }
      } else {
        if (file.text.includes('BLS-ASSESSMENT-INDEX')) throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '此文件是题目索引，导入候选需要题面原文')
        const draft: AssessmentQuestionDraft = { title: file.path.split('/').at(-1) ?? target.title, prompt: file.text,
          options: [], rule: { kind: 'open', points: target.plan?.observations ?? ['解释目标知识及其适用条件'] },
          representation: '题目文件', family: file.path, source: target.id, rationale: '从课程测验目录导入开放自测题',
          requiresReason: true, transfer: false }
        candidate = draft
      }
      const draft = assessmentDraftSchema.safeParse(candidate)
      if (!draft.success) throw new AssessmentError('ASSESSMENT_QUESTION_INVALID', '题目文件缺少必要的题面或规则，或内容太长', 400)
      return { candidates: [draft.data] }
    }
    const exercises = target.evidence.length > 0 ? target.evidence : await assessmentExercises(this.library, courseId, target)
    const source = { ...target, evidence: exercises }
    const { author, candidates, plan } = await authorAssessment(this.ctx, this.library, courseId, source, state, signal)
    await checkAssessmentEvidence(this.library, courseId, source)
    const candidateChecks: QuestionCheck[] = []
    const verificationSignal = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
    for (const draft of candidates) {
      candidateChecks.push(await this.automaticCheck(courseId, source, { ...draft, author }, verificationSignal))
    }
    signal.throwIfAborted()
    await checkAssessmentEvidence(this.library, courseId, source)
    return { candidates, candidateChecks, plan, author, exercises }
  }

  private async automaticCheck(...args: [courseId: string, target: Parameters<typeof blindAssessment>[3],
    question: Parameters<typeof blindAssessment>[4], signal: AbortSignal]): Promise<QuestionCheck> {
    try { return await blindAssessment(this.ctx, this.library, ...args) }
    catch (error) {
      if (!(error instanceof AssessmentError) && !args[3].aborted) throw error
      return { status: 'unavailable', time: new Date().toISOString() }
    }
  }

  private async materialize(courseId: string, state: AssessmentLedger, knowledgeId: string): Promise<void> {
    const questions = state.questions.filter(question => question.knowledgeId === knowledgeId && question.roundId === state.currentRound)
    for (const item of questions) {
      if (item.publicPath === undefined) continue
      await this.library.writeAssessmentIndex(courseId, item.publicPath,
        `# ${item.id}\n\n知识块 ${knowledgeId}\n\n在 Studio 的「检测与反馈」中选中知识块，按发题流程打开此题。\n\n<!-- BLS-ASSESSMENT-INDEX -->\n`)
    }
  }

  private async feedback(courseId: string): Promise<CourseFileContent> {
    try { return await this.library.read(courseId, ASSESSMENT_FEEDBACK_PATH, true) }
    catch (error) {
      if (error instanceof Error && ('code' in error && error.code === 'ENOENT'))
        throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '课程文档/学习反馈.md 缺失，冻结证据已保留')
      throw error
    }
  }

  /** Save an intent before touching Markdown and recover if the file write already succeeded. */
  private async publish(db: DatabaseSync, courseId: string, id: string, revision: number,
    action: Extract<AssessmentAction, { kind: 'publish-feedback' }>, pending?: PublicationRecord): Promise<AssessmentCommandResult> {
    const state = readAssessment(db, courseId)
    const preview = pending ?? state.publications.find(item => item.id === action.previewId && item.status === 'preview')
    if (preview === undefined || preview.roundId !== state.currentRound)
      throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '发布预览已失效，请重新预览')
    const owner = preview.operationId ?? id
    let actual = await this.feedback(courseId)
    if (pending === undefined) {
      if (actual.version !== preview.version) throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '反馈文档已有新修改，请重新预览')
      const course = await readAssessmentCourse(this.library, courseId)
      const round = requireRound(state)
      for (const target of attemptedTargets(round)) await checkAssessmentEvidence(this.library, courseId, target)
      if (previewAssessmentFeedback(state, course, round, actual).markdown !== preview.markdown)
        throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '证据或知识基准已有更新，请重新预览')
      commitAssessment(db, courseId, `intent:${owner}`, revision, action, (current) => {
        const item = current.publications.find(entry => entry.id === preview.id && entry.status === 'preview')
        if (item === undefined) throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '发布预览已失效')
        item.status = 'pending'; item.operationId = owner
        return {}
      })
    }
    if (actual.text !== preview.markdown) {
      if (actual.version !== preview.version) throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '写入期间检测到反馈文档的新修改，请重新预览')
      try { await this.library.save(courseId, preview.path, preview.markdown, preview.version) }
      catch (error) {
        actual = await this.feedback(courseId)
        if (actual.text !== preview.markdown) throw error
      }
      actual = await this.feedback(courseId)
      if (actual.text !== preview.markdown) throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '写后结果与预览不一致，现有文件和原始证据已保留')
    }
    return commitAssessment(db, courseId, owner, readAssessment(db, courseId).revision, action, (current) => {
      const item = current.publications.find(entry => entry.id === preview.id && entry.status === 'pending')
      if (item === undefined) throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '反馈发布状态已变化')
      item.status = 'published'; item.afterVersion = actual.version; item.publishedAt = new Date().toISOString()
      requireRound(current).phase = 'intervened'
      return { publication: { path: item.path, version: actual.version } }
    })
  }
}
