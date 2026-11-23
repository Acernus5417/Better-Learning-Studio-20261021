/** Deterministic grading and mastery replay over frozen assessment records. */
import type { AssessmentMasteryView, AssessmentScoringRule } from '@deepseek-ai/dsh-util-course-document'
import type { AssessmentLedger, AttemptRecord, EvidenceRecord, FinalAnswer, PrivateQuestion } from './course-assessment-store.ts'

export type Verdict = 'correct' | 'incorrect' | 'ungradable'
type Rational = readonly [numerator: bigint, denominator: bigint]
const ABS = (value: bigint): bigint => value < 0n ? -value : value

/** Parse finite, bounded decimal text without executing an expression. */
export function assessmentNumber(text: string): Rational | undefined {
  const parsed = /^([+-]?)(\d*(?:\.\d*)?)(?:[eE]([+-]?\d{1,3}))?$/u.exec(text.trim())
  if (parsed === null || !/\d/u.test(parsed[2] ?? '')) return undefined
  const exponent = Number(parsed[3] ?? 0)
  const [whole = '', fraction = ''] = (parsed[2] ?? '').split('.')
  const digits = whole + fraction
  if (digits.length > 48 || Math.abs(exponent) > 48) return undefined
  const value = BigInt(digits) * (parsed[1] === '-' ? -1n : 1n)
  const scale = exponent - fraction.length
  return scale < 0 ? [value, 10n ** BigInt(-scale)] : [value * 10n ** BigInt(scale), 1n]
}

function numericVerdict(rule: Extract<AssessmentScoringRule, { kind: 'number' }>, raw: string): Verdict {
  const input = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d{1,3})?)\s*(.*?)$/u.exec(raw.trim())
  const value = input === null ? undefined : assessmentNumber(input[1] ?? '')
  const expected = assessmentNumber(rule.expected)
  const tolerance = assessmentNumber(rule.tolerance)
  if (value === undefined || expected === undefined || tolerance === undefined || tolerance[0] < 0n) return 'ungradable'
  const unit = input?.[2] ?? ''
  const conversion = unit === (rule.unit ?? '') ? [1n, 1n] as const : assessmentNumber(rule.conversions?.[unit] ?? '')
  if (conversion === undefined || conversion[0] <= 0n) return 'ungradable'
  const actual: Rational = [value[0] * conversion[0], value[1] * conversion[1]]
  const delta = ABS(actual[0] * expected[1] - expected[0] * actual[1])
  const scale = actual[1] * expected[1]
  const relative = rule.toleranceKind === 'relative' && expected[0] !== 0n
  const bound: Rational = relative ? [tolerance[0] * ABS(expected[0]), tolerance[1] * expected[1]] : tolerance
  return delta * bound[1] <= bound[0] * scale ? 'correct' : 'incorrect'
}

/** Grade one submitted response using the released rule. */
export function gradeAssessment(rule: AssessmentScoringRule, answer: FinalAnswer | undefined): Verdict {
  if (answer === undefined || answer.skipped || answer.raw.trim() === '' || rule.kind === 'open') return 'ungradable'
  return rule.kind === 'choice' ? answer.raw === rule.correct ? 'correct' : 'incorrect' : numericVerdict(rule, answer.raw)
}

export function settleAssessment(attempt: AttemptRecord, questions: readonly PrivateQuestion[], data: {
  readonly id: string
  readonly roundId: string
  readonly title: string
  readonly time: string
}): EvidenceRecord {
  const rows = attempt.releases.flatMap((release) => {
    const question = questions.find(item => item.id === release.questionId)
    if (question === undefined) return []
    const answer = release.answer
    const verdict = gradeAssessment(question.rule, answer)
    const qualified = attempt.formal && answer !== undefined && !answer.help && !release.seenBefore
      && question.status === 'passed' && verdict !== 'ungradable' && attempt.plan.prerequisite === 'satisfied'
      && attempt.plan.sourceRisk === undefined
    let note = ''
    let misconception: string | undefined
    if (question.rule.kind === 'choice' && verdict === 'incorrect') {
      const tag = question.rule.misconceptions?.[answer?.raw ?? '']
      const term = question.terms.find(item => item.id === tag)
      if (term !== undefined) {
        note = `错因候选：${term.title}`
        if (release.review?.coverage === 'observed') misconception = term.id
      }
    }
    if (question.rule.kind === 'number' && verdict === 'incorrect') note = '数值错误，计算或单位原因仍待核实'
    if (answer?.block === '未学过') note = [note, '学习者自报未学过'].filter(Boolean).join(' · ')
    const reasoning = [answer?.reason, release.observation?.text].filter(Boolean).join(' ').trim()
    return [{ question, release, reasoning, item: { questionId: question.id, releaseId: release.id, verdict, qualified, note,
      ...(misconception === undefined ? {} : { misconception }) } }]
  })
  const ruleVersion = attempt.ruleVersion ?? 1
  const complete = rows.length === attempt.questionIds.length
    && (ruleVersion === 1 ? rows.length >= attempt.plan.requiredQuestions : rows.length > 0)
    && rows.every(row => row.release.answer !== undefined && !row.release.answer.skipped
      && (ruleVersion === 1 || row.release.followup !== 'pending'))
  const observed = rows.some(row => row.release.review?.coverage === 'observed')
  const criterionMissed = rows.some(row => row.item.verdict === 'correct' && row.release.review?.coverage === 'observed')
  const objective = ruleVersion === 1 ? rows : rows.filter(row => row.question.rule.kind !== 'open')
  const positive = complete && objective.length > 0 && objective.every(({ question, release, item, reasoning }) => item.qualified && item.verdict === 'correct'
    && release.answer?.confidence === 'high' && (!question.requiresReason || (reasoning !== '' && release.review?.coverage === 'absent')))
    && !observed
  const negative = complete && objective.length > 0 && objective.every(({ item }) => item.qualified && item.verdict === 'incorrect')
    && objective.some(row => row.release.review?.coverage === 'observed')
  const open = rows.filter(row => row.question.rule.kind === 'open' && !row.release.answer?.help && row.question.status === 'passed'
    && !row.release.seenBefore && row.release.review?.coverage === 'absent' && attempt.plan.sourceRisk === undefined
    && attempt.plan.prerequisite === 'satisfied' && attempt.formal)
  const openSupport = complete && open.length === rows.length && open.length > 0 && open.every(row => row.release.review?.supports !== 'none')
    ? open.every(row => row.release.review?.supports === 'explain') ? 'explain' as const : 'understand' as const : undefined
  const substantive = rows.some(row => row.item.verdict !== 'ungradable' || row.question.rule.kind === 'open'
    && row.release.answer !== undefined && !row.release.answer.skipped && row.release.answer.raw.trim() !== '')
  const result = positive ? 'confirmed' : negative ? 'failed' : substantive && complete ? 'observed' : 'insufficient'
  const risk = observed || attempt.plan.prerequisite === 'missing' || attempt.plan.sourceRisk !== undefined
    || rows.some(row => row.item.qualified && row.item.verdict === 'incorrect') && rows.some(row => row.item.verdict === 'correct')
  const reason = result === 'confirmed' ? objective.length === rows.length ? '本次独立客观作答满足要求' : '客观部分通过，开放作答已记录'
    : result === 'failed' ? '预定任务均答错，且独立复核定位到反向表现'
      : result === 'insufficient' ? '答卷未覆盖预定任务，或没有可判定的作答'
        : criterionMissed ? '答案正确，但复核发现关键理由与原理冲突'
          : attempt.limitation ?? (openSupport === undefined ? '保留作答表现，目前证据不足以确证' : '独立复核支持早期理解或复述')
  return { ...data, ruleVersion, attemptId: attempt.id, knowledgeId: attempt.knowledgeId, basis: attempt.basis,
    result, reason, next: result === 'confirmed' ? '选择未见过的不同表征题继续检验'
      : '复习对应知识块的适用条件，再用未见题复测', risk,
    representations: [...new Set((positive ? objective : rows).map(row => row.question.representation))],
    families: [...new Set((positive ? objective : rows).map(row => row.question.family))],
    transfer: positive && objective.some(({ question }) => question.transfer && (question.blind?.status === 'independent'
      && question.blind.transferVerified === true || question.reviews?.some(review => review.independentTask) === true)),
    reversal: criterionMissed && attempt.formal && rows.some(row => row.item.qualified && row.release.review?.coverage === 'observed'),
    ...(openSupport === undefined ? {} : { openSupport }), items: rows.map(row => row.item) }
}

/** Drop retracted evidence and apply no more than one promotion per independent attempt. */
export function replayAssessment(state: AssessmentLedger, current: ReadonlyMap<string, string>): AssessmentMasteryView[] {
  const withdrawn = new Set(state.withdrawals.map(item => item.evidenceId))
  const result = new Map<string, {
    item: EvidenceRecord
    level: number
    failures: number
    confirmations: number
    risk: boolean
    representations: Set<string>
  }>()
  for (const item of state.evidence) {
    if (withdrawn.has(item.id) || current.get(item.knowledgeId) !== item.basis) continue
    const prior = result.get(item.knowledgeId) ?? {
      item, level: 0, failures: 0, confirmations: 0, risk: false, representations: new Set<string>(),
    }
    if (item.result === 'confirmed') {
      const different = item.representations.some(value => !prior.representations.has(value))
      prior.confirmations++
      prior.failures = 0
      prior.risk = false
      if (prior.level < 3 || (prior.level === 3 && prior.confirmations >= 2 && different) || (prior.level === 4 && item.transfer))
        prior.level++
      for (const value of item.representations) prior.representations.add(value)
    } else if (item.reversal || item.result === 'failed') {
      prior.failures++
      prior.risk = true
      if (item.reversal || prior.failures >= 2) { prior.level = Math.max(0, prior.level - 1); prior.failures = 0 }
    } else if (item.openSupport !== undefined && (prior.level === 0 || (prior.level === 1 && item.openSupport === 'explain'))) {
      prior.level++
    } else if (item.risk) prior.risk = true
    prior.item = item
    result.set(item.knowledgeId, prior)
  }
  return [...result.values()].map(({ item, level, confirmations, risk }) => {
    const confidence = Math.max(0, Math.min(2, confirmations) - Number(risk))
    return { knowledgeId: item.knowledgeId, title: item.title, level, confirmations, evidenceId: item.id,
      confidence: confidence === 2 ? 'high' : confidence === 1 ? 'medium' : 'low', result: item.result,
      reason: item.reason, next: item.next, date: item.time }
  })
}
