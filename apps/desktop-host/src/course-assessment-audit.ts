/** Gold-standard annotations and privacy-preserving report and ledger projections. */
import type { AssessmentGold, AssessmentReport, AssessmentView } from '@deepseek-ai/dsh-util-course-document'
import type { AssessmentLedger, EvidenceRecord, GoldReview } from './course-assessment-store.ts'
import { AssessmentError } from './course-assessment-store.ts'
import { replayAssessment } from './course-assessment-rules.ts'

const reviewerKey = (name: string): string => name.normalize('NFKC').trim().toLowerCase()

/** Independent records must refer to an actual frozen response and remain separate from grading. */
export function addAssessmentGold(state: AssessmentLedger, input: AssessmentGold): void {
  const evidence = state.evidence.find(item => item.id === input.evidenceId)
  if (evidence === undefined || state.withdrawals.some(item => item.evidenceId === evidence.id))
    throw new AssessmentError('ASSESSMENT_SCOPE_REQUIRED', '金标准必须对应仍有效的冻结证据')
  if (input.kind === 'item' && !evidence.items.some(item => item.releaseId === input.releaseId && item.qualified))
    throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '此题次没有正式资格，请将其保留为探索记录')
  if (input.kind === 'mastery' && evidence.result === 'insufficient')
    throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '此知识块缺少可评估的冻结结果')
  const same = (entry: GoldReview): boolean => entry.evidenceId === input.evidenceId && entry.kind === input.kind
    && (entry.kind !== 'item' || (input.kind === 'item' && entry.releaseId === input.releaseId))
  if (state.gold.some(entry => same(entry) && reviewerKey(entry.reviewer) === reviewerKey(input.reviewer)))
    throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '同一复核者已为此样本登记结果')
  if (input.adjudicates && state.gold.filter(entry => same(entry) && !entry.adjudicates).length < 2)
    throw new AssessmentError('ASSESSMENT_REVIEW_REQUIRED', '分歧裁决须先有两个独立评分')
  state.gold.push({ ...input, at: new Date().toISOString() })
}

function consensus<T extends GoldReview>(records: readonly T[], key: (record: T) => string): T | undefined {
  const normal = records.filter(item => !item.adjudicates)
  const [left, right] = normal
  if (left === undefined || right === undefined) return undefined
  return key(left) === key(right) ? left : records.findLast(item => item.adjudicates)
}

/** Separate individual feedback from aggregate claims based on a sufficient blinded reference. */
export function assessmentAuditReport(state: AssessmentLedger): AssessmentReport {
  const releases = state.rounds.flatMap(round => round.attempts.flatMap(attempt => attempt.releases))
  const withdrawn = new Set(state.withdrawals.map(item => item.evidenceId))
  const valid = state.evidence.filter(item => !withdrawn.has(item.id))
  const grades = { correct: 0, incorrect: 0, ungradable: 0 }
  const items = valid.flatMap(evidence => evidence.items.map(item => ({ evidence, item })))
  for (const { item } of items) grades[item.verdict]++
  const formal = items.filter(({ item }) => item.qualified).length
  let independentGold = 0, agreeing = 0, diagnosticGold = 0, diagnosticClassified = 0, diagnosticMatches = 0
  let masteryGold = 0, masteryExact = 0, masteryAdjacent = 0
  for (const { item, evidence } of items) {
    if (!item.qualified) continue
    const gold = consensus(state.gold.filter((entry): entry is Extract<GoldReview, { kind: 'item' }> =>
      entry.kind === 'item' && entry.releaseId === item.releaseId && entry.evidenceId === evidence.id),
    entry => JSON.stringify([entry.verdict, entry.misconception ?? '']))
    if (gold === undefined) continue
    independentGold++
    if (gold.verdict === item.verdict) agreeing++
    if (gold.verdict === 'incorrect' && gold.misconception !== undefined) {
      diagnosticGold++
      if (item.misconception !== undefined) diagnosticClassified++
      if (item.misconception === gold.misconception) diagnosticMatches++
    }
  }
  const byId = new Map(valid.map(entry => [entry.id, entry]))
  const mastered = new Set<string>()
  for (const review of state.gold) {
    if (review.kind !== 'mastery' || mastered.has(review.evidenceId)) continue
    const evidence = byId.get(review.evidenceId)
    if (evidence === undefined) continue
    const gold = consensus(state.gold.filter((entry): entry is Extract<GoldReview, { kind: 'mastery' }> =>
      entry.kind === 'mastery' && entry.evidenceId === review.evidenceId), entry => String(entry.level))
    if (gold === undefined) continue
    mastered.add(review.evidenceId)
    const level = masteryAtEvidence(state, evidence)
    masteryGold++
    if (level === gold.level) masteryExact++
    if (Math.abs(level - gold.level) <= 1) masteryAdjacent++
  }
  const effectiveRate = releases.length === 0 ? null : formal / releases.length
  return { rounds: state.rounds.length, issued: releases.length, submitted: releases.filter(release => release.answer !== undefined).length,
    uncertainDelivery: releases.filter(release => release.answer === undefined).length, formal,
    verified: releases.filter(release => state.questions.some(question => question.id === release.questionId && question.status === 'passed')).length,
    effectiveRate, grades, independentGold, agreement: independentGold === 0 ? null : agreeing / independentGold,
    exposureExcluded: releases.filter(release => release.seenBefore).length,
    diagnostics: { gold: diagnosticGold, classified: diagnosticClassified, matched: diagnosticMatches },
    masteryAgreement: { gold: masteryGold, exact: masteryExact, adjacent: masteryAdjacent },
    status: diagnosticGold >= 100 && masteryGold > 0 && (effectiveRate ?? 0) >= 0.6 ? 'eligible' : 'exploratory' }
}

function masteryAtEvidence(state: AssessmentLedger, evidence: EvidenceRecord): number {
  const index = state.evidence.indexOf(evidence)
  const history = { ...state, evidence: state.evidence.slice(0, index + 1) }
  return replayAssessment(history, new Map([[evidence.knowledgeId, evidence.basis]]))[0]?.level ?? 0
}

/** Export the ten named audit views as one coherent snapshot of a committed revision. */
export function assessmentLedgerFiles(state: AssessmentLedger, basis: ReadonlyMap<string, string>,
  admission: AssessmentView['admission']): Readonly<Record<string, string>> {
  const json = (value: unknown): string => JSON.stringify({ courseId: state.courseId, revision: state.revision, data: value }, null, 2) + '\n'
  const list = (value: readonly unknown[]): string => value.map(row => JSON.stringify({ courseId: state.courseId, revision: state.revision, data: row }) + '\n').join('')
  return {
    '课程准入.json': json(admission),
    '验证范围.json': json(state.rounds.map(({ id, mode, ordinal, admission, basis, remaining, targets, createdAt }) => ({
      id, mode, ordinal, admission, basis, createdAt, remaining,
      targets: targets.map(({ id, path, anchor, basis: sourceBasis }) => ({ id, path, anchor, basis: sourceBasis })),
    }))),
    '检测方案.jsonl': list(state.rounds.flatMap(round => round.targets.map(({ id, plan, insufficient }) => ({ roundId: round.id, knowledgeId: id, plan, insufficient })))),
    'MC词表.json': json(state.terms),
    '题池.jsonl': list(state.questions),
    '作答记录.jsonl': list(state.rounds.flatMap(round => round.attempts.map(item => ({ roundId: round.id, ...item })))),
    '证据.jsonl': list([...state.evidence.map(item => ({ type: 'evidence', ...item })),
      ...state.withdrawals.map(item => ({ type: 'withdrawal', ...item })), ...state.gold.map(item => ({ type: 'gold', ...item }))]),
    '掌握状态.json': json(replayAssessment(state, basis)),
    '验证游标.json': json(state.rounds.map(({ id, phase, currentAttempt }) => ({ id, phase, currentAttempt, active: id === state.currentRound }))),
    '投影回执.json': json(state.publications.filter(item => item.status === 'published' || item.status === 'pending')),
  }
}
