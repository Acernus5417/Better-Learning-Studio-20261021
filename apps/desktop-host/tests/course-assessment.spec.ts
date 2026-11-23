import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { CourseId, AssessmentCommand, AssessmentPlanInput, AssessmentQuestionDraft } from '@deepseek-ai/dsh-util-course-document'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it } from 'vitest'
import { CourseLibrary } from '../src/course-library.ts'
import { CourseAssessmentService } from '../src/course-assessment.ts'
import { readAssessmentCourse, resolveAssessmentSelection } from '../src/course-assessment-source.ts'
import { applyAssessment } from '../src/course-assessment-round.ts'
import { addAssessmentGold, assessmentAuditReport } from '../src/course-assessment-audit.ts'
import { gradeAssessment, replayAssessment, settleAssessment } from '../src/course-assessment-rules.ts'
import { emptyAssessment, type AttemptRecord, type EvidenceRecord, type FinalAnswer, type PrivateQuestion } from '../src/course-assessment-store.ts'

const roots: string[] = []
const libraries: CourseLibrary[] = []
afterEach(async () => {
  for (const library of libraries.splice(0)) library.dispose()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 })))
})
const K = 'K-000001'
const feedback = '课程文档/学习反馈.md'
const content = '课程文档/知识内容.md'
const plan: AssessmentPlanInput = { method: 'objective', goal: '根据坐标执行向量加法', counterexample: '把两个向量的横坐标与纵坐标交叉相加',
  disproof: '按对应分量逐项相加', observations: ['能分别算出两个分量'], prerequisite: 'satisfied', requiredQuestions: 1, references: [K] }
const draft = (n: number): AssessmentQuestionDraft => ({ title: '向量加法', prompt: `第 ${n} 题，向量坐标相加后应选何值？`,
  options: [{ id: 'A', label: '按对应分量相加' }, { id: 'B', label: '交叉相加' }], rule: { kind: 'choice', correct: 'A' },
  representation: `表征-${n}`, family: `题材-${n}`, source: K, rationale: '课程给出了逐项定义', requiresReason: false, transfer: false })

async function fixture(context = {} as Context) {
  const root = await mkdtemp(join(tmpdir(), 'bls-assessment-impl-'))
  roots.push(root)
  const library = new CourseLibrary(root, { workspace: async () => 'assessment-fixture' as WorkspaceId,
    session: async () => randomUUID() as SessionId, sessionValid: async () => true })
  libraries.push(library)
  const course = await library.create('向量练习')
  const setup = async (path: string, text: string) => {
    await library.createFile(course.id, path, false)
    const before = await library.read(course.id, path)
    await library.save(course.id, path, text, before.version)
  }
  await setup(content, [
    '# 知识内容', '<!-- BL-CHAPTER:BEGIN KC-001 -->', '## 向量', 'KC-001 ^KC-001',
    '<!-- BL-K:BEGIN K-000001 -->', '### 向量的加法', 'K-000001 ^K-000001', '对应分量各自相加。', '<!-- BL-K:END K-000001 -->',
    '<!-- BL-K:BEGIN K-000002 -->', '### 向量的长度', 'K-000002 ^K-000002', '使用欧氏距离。', '<!-- BL-K:END K-000002 -->',
    '<!-- BL-CHAPTER:END KC-001 -->',
  ].join('\n\n') + '\n')
  await setup(feedback, '# 学习反馈\n\n我的手写记录。\n')
  const service = new CourseAssessmentService(context, library)
  let revision = 0
  const send = async (command: AssessmentCommand, operationId = randomUUID()) => {
    const result = await service.command(course.id, { operationId, expectedRevision: revision, command }, new AbortController().signal)
    revision = result.revision
    return result
  }
  async function view() { return (await service.view(course.id, '')).value!.assessment }
  return { root, course, library, service, send, view, sync: (value: number) => { revision = value } }
}

async function prepare(bench: Awaited<ReturnType<typeof fixture>>, total = 1) {
  await bench.send({ kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true })
  for (let i = 1; i <= total; i++) await bench.send({ kind: 'add-question', knowledgeId: K, draft: draft(i) })
  await bench.send({ kind: 'start-attempt', knowledgeId: K })
  const attempt = (await bench.view()).round!.attempt!.id
  await bench.send({ kind: 'release-question', attemptId: attempt })
  const release = (await bench.view()).round!.attempt!.next!.releaseId
  return { attempt, release }
}

function modelReplies(...replies: Array<string | Promise<string>>) {
  const prompts: string[] = []
  let disposed = 0
  const route = { provider: 'fixture', model: 'assessment-author' }
  const context = {
    sessionController: {
      resolveAgent: async () => ({ agent: { session: {} } }),
      modelCatalog: async () => ({ default: route, groups: [{ id: route.provider, models: [{ id: route.model }] }] }),
    },
    sessionProjections: { stateOf: () => undefined },
    subagents: {
      startActivation: async ({ request }: { request: { prompt: [{ text: string }] } }) => {
        prompts.push(request.prompt[0].text)
        const text = replies.shift()
        if (text === undefined) throw new Error('The model was called after its replies were exhausted')
        return { result: Promise.resolve(text).then(reply => ({ stopReason: 'completed', output: [{ type: 'text', text: reply }] })),
          dispose: async () => { disposed += 1 } }
      },
    },
  } as unknown as Context
  return { context, prompts, disposed: () => disposed }
}

describe('course assessment service', () => {
  it('acknowledges and reuses background preparation requests while the model is pending', async () => {
    const reply = Promise.withResolvers<string>()
    const { context, prompts } = modelReplies(reply.promise)
    const bench = await fixture(context)
    await bench.send({ kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true })
    const request = { operationId: randomUUID(), expectedRevision: (await bench.view()).revision,
      command: { kind: 'prepare-questions', knowledgeId: K } }
    expect(bench.service.prepareRequest(bench.course.id, request)).toEqual({ pending: true })
    await expect.poll(() => prompts.length).toBe(1)
    expect(bench.service.prepareRequest(bench.course.id, request)).toEqual({ pending: true })
    expect(bench.service.prepareRequest(bench.course.id, { ...request, operationId: randomUUID() })).toEqual({ pending: true })
    reply.resolve(JSON.stringify({ questions: [draft(1)] }))
    await expect.poll(() => bench.service.prepareRequest(bench.course.id, request)).toMatchObject({ pending: false })
    expect((await bench.view()).round?.targets[0]?.questions).toHaveLength(1)
    expect(prompts).toHaveLength(1)
    bench.service.dispose()
  })

  it('disposes the model worker even when its accepted turn has not returned', async () => {
    const reply = Promise.withResolvers<string>()
    const { context, prompts, disposed } = modelReplies(reply.promise)
    const bench = await fixture(context)
    await bench.send({ kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true })
    const request = { operationId: randomUUID(), expectedRevision: (await bench.view()).revision,
      command: { kind: 'prepare-questions', knowledgeId: K } }
    const controller = new AbortController()
    const pending = bench.service.command(bench.course.id, request, controller.signal)
    const checked = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await expect.poll(() => prompts.length).toBe(1)
    controller.abort()
    await checked
    expect(disposed()).toBe(1)
    expect((await bench.view()).round?.targets[0]?.questions).toHaveLength(0)
    reply.resolve('{}')
  })

  it('accepts all seven valid questions when the model echoes the input fields', async () => {
    const questions = Array.from({ length: 7 }, (_, i) => draft(i + 1))
    const { context, prompts } = modelReplies(JSON.stringify({
      knowledgeId: K, body: '回显原始正文', priorPrompts: [], exercises: [], plan, questions,
    }))
    const bench = await fixture(context)
    await bench.send({ kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true })
    await bench.send({ kind: 'prepare-questions', knowledgeId: K })
    const target = (await bench.view()).round?.targets[0]
    expect(target?.plan?.requiredQuestions).toBe(7)
    expect(target?.questions).toHaveLength(7)
    await bench.send({ kind: 'start-attempt', knowledgeId: K })
    const attemptId = (await bench.view()).round!.attempt!.id
    await bench.send({ kind: 'release-question', attemptId })
    expect((await bench.view()).round?.attempt?.next).toMatchObject({ prompt: questions[0]?.prompt, ordinal: 1, total: 7 })
    expect(prompts).toHaveLength(1)
  })

  it('retries an unreadable response and saves sparse questions without manual plan fields', async () => {
    const response = { plan: { method: 'structured', observations: null, goal: '计算结果并解释' }, questions: [
      { prompt: '用对应分量求出指定向量的横坐标。', rule: { kind: 'number', expected: 3 } },
      { prompt: '解释相加时为什么要匹配同一轴。', rule: { kind: 'open', points: ['独立的坐标分量'] } },
      { prompt: '缺少答案的计算题', rule: { kind: 'number' } },
    ] }
    const fence = '```'
    const json = ['题单如下。', fence + 'json', JSON.stringify(response), fence, '生成完成。'].join('\n')
    const { context, prompts } = modelReplies('{"questions":[', json)
    const bench = await fixture(context)
    await bench.send({ kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true })
    await bench.send({ kind: 'prepare-questions', knowledgeId: K })
    const target = (await bench.view()).round?.targets[0]
    expect(target?.plan).toMatchObject({ method: 'structured', goal: '计算结果并解释', requiredQuestions: 2 })
    expect(target?.questions.map(item => item.kind)).toEqual(['number', 'open'])
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('重试整套出题')
  })

  it('preserves the existing set if the model also fails its retry', async () => {
    const { context, prompts } = modelReplies(JSON.stringify({ questions: [draft(1)] }), '{}',
      JSON.stringify({ questions: [{ prompt: '无答案', rule: { kind: 'choice' } }] }))
    const bench = await fixture(context)
    await bench.send({ kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true })
    await bench.send({ kind: 'prepare-questions', knowledgeId: K })
    const before = await bench.view()
    await expect(bench.send({ kind: 'prepare-questions', knowledgeId: K })).rejects.toThrow('自动出题已重试')
    expect(await bench.view()).toEqual(before)
    expect(prompts).toHaveLength(3)
  })

  it('maps a fresh cross-block selection and verifies the explicit scope in the Host', async () => {
    const bench = await fixture()
    const file = await bench.library.read(bench.course.id, content)
    const start = file.text.indexOf('对应分量')
    const end = file.text.indexOf('欧氏距离') + 4
    const targets = await resolveAssessmentSelection(bench.library, bench.course.id, { path: file.path, version: file.version, start, end })
    expect(targets.map(item => item.knowledgeId)).toEqual([K, 'K-000002'])
    await bench.send({ kind: 'confirm-scope', selected: K, scope: 'selection', selectedIds: targets.map(item => item.knowledgeId),
      mode: 'practice', confirmDelivery: true, sourceVersion: file.version })
    expect((await bench.view()).round?.targets.map(item => item.id)).toEqual([K, 'K-000002'])
    await expect(resolveAssessmentSelection(bench.library, bench.course.id, { path: file.path, version: 'stale', start, end }))
      .rejects.toMatchObject({ code: 'ASSESSMENT_SCOPE_STALE' })
  }, 20_000)
  it('admits automatically checked questions, limits missing independent checks, and rejects disagreement', async () => {
    const bench = await fixture()
    const course = await readAssessmentCourse(bench.library, bench.course.id)
    const state = emptyAssessment(bench.course.id)
    applyAssessment(state, course, { kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true })
    const proof = { model: 'fixture/independent', solve: 'fixture solution', align: 'fixture alignment', time: '2026-11-19' }
    applyAssessment(state, course, { kind: 'prepare-questions', knowledgeId: K }, {
      plan, candidates: [draft(1), draft(2), draft(3)], candidateChecks: [
        { ...proof, status: 'independent' }, { status: 'unavailable', time: proof.time }, { ...proof, status: 'disagreement' },
      ],
    })
    expect(state.rounds[0]?.targets[0]?.plan?.prerequisite).toBe('satisfied')
    expect(state.questions.map(question => question.status)).toEqual(['passed', 'provisional', 'rejected'])
  })

  it('reuses the stored order in another round and permits immediate limited repeat practice', async () => {
    const bench = await fixture()
    const course = await readAssessmentCourse(bench.library, bench.course.id)
    const state = emptyAssessment(bench.course.id)
    const scope = { kind: 'confirm-scope', selected: K, scope: 'knowledge', mode: 'practice', confirmDelivery: true } as const
    applyAssessment(state, course, scope)
    applyAssessment(state, course, { kind: 'prepare-questions', knowledgeId: K }, {
      plan, candidates: Array.from({ length: 7 }, (_, index) => draft(index + 1)),
      candidateChecks: Array.from({ length: 7 }, () => ({ status: 'unavailable', time: '2026-11-19' })),
    })
    applyAssessment(state, course, { kind: 'start-attempt', knowledgeId: K })
    const first = state.rounds[0]!.attempts[0]!
    expect(first.questionIds).toHaveLength(7)
    for (const id of first.questionIds) state.exposed.push({ questionId: id, via: 'delivery', time: new Date().toISOString() })
    applyAssessment(state, course, { kind: 'finish-attempt', attemptId: first.id })
    applyAssessment(state, course, { kind: 'freeze-round' })
    applyAssessment(state, course, { kind: 'schedule-recheck', knowledgeId: K, allowSeen: true })
    const recheck = state.rounds[0]!.attempts[1]!
    expect(recheck.questionIds).toEqual(first.questionIds)
    expect(recheck.formal).toBe(false)
    applyAssessment(state, course, { kind: 'finish-attempt', attemptId: recheck.id })
    applyAssessment(state, course, { kind: 'freeze-round' })
    applyAssessment(state, course, scope)
    applyAssessment(state, course, { kind: 'start-attempt', knowledgeId: K })
    expect(state.rounds[1]?.attempts[0]?.questionIds).toEqual(first.questionIds)
  })

  it('recovers the same original answer, protects notes, and publishes once', async () => {
    const bench = await fixture()
    expect((await readdir(join(bench.root, bench.course.id, '.studio'))).includes('learning')).toBe(false)
    const first = await bench.view()
    const retired = [
      { kind: 'review-admission', adjudicates: false,
        review: { reviewer: '此前的人工评分者', checks: [{ code: 'A1', numerator: 1, denominator: 1, finding: '有依据' }], note: '旧表' } },
      { kind: 'review-question', knowledgeId: K, questionId: 'Q1@1', review: { reviewer: '此前的审题者', note: '旧审批',
        solvable: true, aligned: true, scoring: true, recalculated: true, independentTask: true, decision: 'passed' } },
    ]
    for (const command of retired) {
      await expect(bench.service.command(bench.course.id, { operationId: randomUUID(), expectedRevision: 0, command },
        new AbortController().signal)).rejects.toMatchObject({ code: 'ASSESSMENT_COMMAND' })
    }
    expect(first.knowledge.map(item => item.id)).toEqual([K, 'K-000002'])
    expect((await bench.service.view(bench.course.id, (await bench.service.view(bench.course.id, '')).revision)).value).toBeUndefined()
    const { attempt, release } = await prepare(bench)
    const visible = await bench.view()
    expect(visible.round!.attempt!.next?.prompt).toContain('向量坐标')
    expect(JSON.stringify(visible)).not.toContain('"correct"')
    expect(visible.round!.attempt!.formal).toBe(false)
    const publicPath = visible.round!.targets[0]!.questions[0]!.publicPath!
    const publicText = await readFile(join(bench.root, bench.course.id, publicPath), 'utf8')
    expect(publicText).toContain('BLS-ASSESSMENT-INDEX')
    expect(publicText).not.toContain('按对应分量相加')
    await bench.send({ kind: 'pause-attempt', attemptId: attempt })
    const restarted = new CourseAssessmentService({} as Context, bench.library)
    expect((await restarted.view(bench.course.id, '')).value!.assessment.round!.attempt).toMatchObject({ id: attempt, status: 'paused' })
    await bench.send({ kind: 'resume-attempt', attemptId: attempt })
    expect((await bench.view()).round!.attempt!.next!.releaseId).toBe(release)
    const submit = { kind: 'submit-answer', attemptId: attempt, releaseId: release, answer: 'A', skipped: false, confidence: 'high', help: false } as const
    const operation = randomUUID()
    const original = await bench.send(submit, operation)
    expect(await bench.send(submit, operation)).toEqual(original)
    await expect(bench.send({ ...submit, answer: 'B' }, operation)).rejects.toMatchObject({ code: 'ASSESSMENT_OPERATION_CONFLICT' })
    await bench.send({ kind: 'finish-attempt', attemptId: attempt })
    await bench.send({ kind: 'freeze-round' })
    expect((await bench.view()).mastery[0]).toMatchObject({ level: 0, result: 'observed', confirmations: 0 })
    await bench.send({ kind: 'preview-feedback' })
    const stale = (await bench.view()).preview!.id
    const note = await bench.library.read(bench.course.id, feedback)
    await bench.library.save(bench.course.id, feedback, note.text + '另一窗口的新笔记。\n', note.version)
    await expect(bench.send({ kind: 'publish-feedback', previewId: stale })).rejects.toMatchObject({ code: 'ASSESSMENT_FEEDBACK_CONFLICT' })
    await bench.send({ kind: 'preview-feedback' })
    const publish = { kind: 'publish-feedback', previewId: (await bench.view()).preview!.id } as const
    const publicationId = randomUUID()
    const accepted = await bench.send(publish, publicationId)
    expect(accepted.publication?.path).toBe(feedback)
    expect(await bench.send(publish, publicationId)).toEqual(accepted)
    const written = (await bench.library.read(bench.course.id, feedback)).text
    expect(written).toContain('另一窗口的新笔记。')
    expect(written.match(/BL-VERIFY:BEGIN/gu)).toHaveLength(1)
    expect(written).toContain('K-000001')
    expect(await bench.service.query(bench.course.id, 'report', '', 0)).toMatchObject({ issued: 1, submitted: 1, formal: 0, status: 'exploratory' })
    const exported = await bench.send({ kind: 'export-ledgers' })
    expect(exported.exported?.files).toBe(10)
    expect((await readdir(join(bench.root, bench.course.id, exported.exported!.path))).sort()).toEqual([
      'MC词表.json', '课程准入.json', '作答记录.jsonl', '投影回执.json', '掌握状态.json', '检测方案.jsonl', '证据.jsonl', '题池.jsonl', '验证游标.json', '验证范围.json',
    ].sort())
  }, 30_000)

  it('saves the first response before collecting neutral follow-up across a pause', async () => {
    const bench = await fixture()
    const { attempt, release } = await prepare(bench)
    await bench.send({ kind: 'submit-answer', attemptId: attempt, releaseId: release, answer: 'B', skipped: false,
      confidence: 'high', help: false })
    const pending = (await bench.view()).round!.attempt!
    expect(pending).toMatchObject({ status: 'answering', completed: 1, followup: { releaseId: release } })
    expect(pending.next).toBeUndefined()
    await bench.send({ kind: 'pause-attempt', attemptId: attempt })
    await bench.send({ kind: 'resume-attempt', attemptId: attempt })
    expect((await bench.view()).round?.attempt?.followup?.releaseId).toBe(release)
    await bench.send({ kind: 'submit-observation', attemptId: attempt, releaseId: release, text: '我误把不同轴上的分量相加。', skipped: false })
    await bench.send({ kind: 'finish-attempt', attemptId: attempt })
    expect((await bench.view()).round?.attempt?.review[0]).toMatchObject({ answer: 'B', reason: '我误把不同轴上的分量相加。' })
  }, 30_000)

  it('permits an unrelated change and pauses a changed knowledge block', async () => {
    const bench = await fixture()
    const { attempt, release } = await prepare(bench)
    const file = await bench.library.read(bench.course.id, content)
    await bench.library.save(bench.course.id, content, file.text.replace('使用欧氏距离。', '用平方和开方。'), file.version)
    await bench.send({ kind: 'pause-attempt', attemptId: attempt })
    await bench.send({ kind: 'resume-attempt', attemptId: attempt })
    const fresh = await bench.library.read(bench.course.id, content)
    await bench.library.save(bench.course.id, content, fresh.text.replace('对应分量各自相加。', '各分量的内容已修订。'), fresh.version)
    await expect(bench.send({ kind: 'submit-answer', attemptId: attempt, releaseId: release, answer: 'A', skipped: false,
      confidence: 'high', help: false })).rejects.toMatchObject({ code: 'ASSESSMENT_SCOPE_STALE' })
    await bench.send({ kind: 'finish-attempt', attemptId: attempt })
    await bench.send({ kind: 'close-round' })
    expect((await bench.view()).round?.phase).toBe('frozen')
    expect(await bench.service.query(bench.course.id, 'history', K, 0)).toMatchObject({ entries: [{ current: false, result: 'insufficient' }] })
  }, 30_000)
})

describe('deterministic grading and versioned evidence', () => {
  const answer = (raw: string, confidence: FinalAnswer['confidence'] = 'high'): FinalAnswer => ({ raw, confidence, skipped: false, help: false, time: '2026-11-19' })
  const numeric = { kind: 'number', expected: '1', tolerance: '0.01', toleranceKind: 'absolute', unit: 'm', conversions: { cm: '0.01' } } as const
  it.each([['1.01 m', 'correct'], ['1.0101 m', 'incorrect'], ['100 cm', 'correct'], ['1', 'ungradable'],
    ['1 kg', 'ungradable'], ['1+0 m', 'ungradable'], ['1e0 m', 'correct'], ['0.99 m', 'correct']])('grades %s at exact boundaries', (raw, result) => {
    expect(gradeAssessment(numeric, answer(raw))).toBe(result)
  })

  it('keeps weak observations and correct-looking reversals out of confirmation counts', () => {
    const question: PrivateQuestion = { ...draft(1), id: 'Q1@1', number: 1, version: 1, knowledgeId: K, basis: 'b', roundId: 'round',
      terms: [], createdAt: '2026-11-19', status: 'passed', reviews: [] }
    const make = (raw: string, rated: FinalAnswer['confidence'], coverage?: 'observed' | 'absent', seenBefore = false): AttemptRecord => ({
      id: 'attempt', knowledgeId: K, basis: 'b', plan, questionIds: [question.id], recheck: false, formal: true,
      createdAt: '2026-11-19', interruptions: [], status: 'finished', releases: [{ id: 'release', questionId: question.id, issuedAt: '2026-11-19',
        seenBefore, answer: answer(raw, rated), ...(coverage === undefined ? {} : { review: { reviewer: 'Re', coverage, supports: 'none', note: 'check', time: '2026-11-19' } }) }],
    })
    const finish = (attempt: AttemptRecord) => settleAssessment(attempt, [question], { id: 'ev', roundId: 'round', title: '向量', time: '2026-11-19' })
    expect(finish(make('A', 'high')).result).toBe('confirmed')
    expect(finish(make('A', 'low')).result).toBe('observed')
    expect(finish(make('A', 'high', 'observed'))).toMatchObject({ result: 'observed', reversal: true })
    expect(finish(make('B', 'high', 'observed')).result).toBe('failed')
    expect(finish(make('A', 'high', 'absent', true)).result).toBe('observed')
    expect(finish(make('', 'unknown')).result).toBe('insufficient')
  })

  it('reports disagreement separately until an independent adjudicator settles the gold label', () => {
    const state = emptyAssessment('fixture')
    const evidence: EvidenceRecord = { id: 'gold-case', roundId: 'round', knowledgeId: K, basis: 'b', title: '向量',
      time: '2026-11-19', ruleVersion: 1, result: 'observed', reason: '', next: '', risk: false, representations: [],
      families: [], transfer: false, reversal: false,
      items: [{ questionId: 'Q1@1', releaseId: 'release', verdict: 'correct', qualified: true, note: '' }] }
    state.evidence.push(evidence)
    const gold = { kind: 'item', evidenceId: evidence.id, releaseId: 'release', blind: true, note: '独立夹具复核', adjudicates: false } as const
    addAssessmentGold(state, { ...gold, reviewer: 'reviewer-a', verdict: 'correct' })
    expect(() => addAssessmentGold(state, { ...gold, reviewer: 'REVIEWER-A', verdict: 'correct' })).toThrow()
    addAssessmentGold(state, { ...gold, reviewer: 'reviewer-b', verdict: 'incorrect' })
    expect(assessmentAuditReport(state)).toMatchObject({ agreement: null, independentGold: 0, status: 'exploratory' })
    addAssessmentGold(state, { ...gold, reviewer: 'reviewer-c', verdict: 'correct', adjudicates: true })
    expect(assessmentAuditReport(state)).toMatchObject({ agreement: 1, independentGold: 1, status: 'exploratory' })
  })

  it('replays one promotion per attempt, one drop per failed pair, and evidence withdrawal', () => {
    const state = emptyAssessment('fixture' as CourseId)
    const make = (id: string, result: EvidenceRecord['result']): EvidenceRecord => ({ id, roundId: 'round', knowledgeId: K, basis: 'b',
      title: '向量', time: '2026-11-19', ruleVersion: 1, result, reason: '', next: '', risk: false, representations: [id],
      families: [id], transfer: false, reversal: false, items: [] })
    const basis = new Map([[K, 'b']])
    state.evidence.push(make('e1', 'confirmed'), make('e2', 'confirmed'), make('e3', 'confirmed'))
    expect(replayAssessment(state, basis)[0]).toMatchObject({ level: 3, confidence: 'high', confirmations: 3 })
    state.evidence.push(make('f1', 'failed'), make('f2', 'failed'))
    expect(replayAssessment(state, basis)[0]).toMatchObject({ level: 2, confidence: 'medium' })
    state.withdrawals.push({ evidenceId: 'f2', reason: '题目有误', time: '2026-11-19' })
    expect(replayAssessment(state, basis)[0]?.level).toBe(3)
    expect(replayAssessment(state, new Map([[K, 'changed']]))).toEqual([])
  })
})
