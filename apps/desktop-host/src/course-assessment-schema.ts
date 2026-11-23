/** Validate commands and model-authored candidates at their input boundaries. */
import { z } from 'zod'

const id = z.string().trim().min(1).max(180)
const text = z.string().trim().min(1).max(4000)
const short = z.string().trim().min(1).max(180)
const method = z.enum(['objective', 'structured', 'dialogue'])
const confidence = z.enum(['low', 'medium', 'high', 'unknown'])
const coverage = z.enum(['observed', 'absent', 'unseen'])
const planSettings = z.object({ goal: text, counterexample: text, disproof: text,
  observations: z.array(text).min(1), prerequisite: z.enum(['satisfied', 'missing', 'unknown']),
  references: z.array(short).max(20), sourceRisk: text.optional() })

const choiceRule = z.object({ kind: z.literal('choice'), correct: id, misconceptions: z.record(id, id).optional() })
const numberRule = z.object({ kind: z.literal('number'), expected: short, tolerance: short, toleranceKind: z.enum(['absolute', 'relative']),
  unit: short.optional(), conversions: z.record(short, short).optional() })
const openRule = z.object({ kind: z.literal('open'), points: z.array(text).min(1).max(5), followup: text.optional() })
const rule = z.discriminatedUnion('kind', [choiceRule.strict(), numberRule.strict(), openRule.strict()])

export const assessmentDraftSchema = z.object({ title: short, prompt: text, options: z.array(z.object({ id, label: text }).strict()).max(6),
  rule, representation: short, family: short, source: short, rationale: text, requiresReason: z.boolean(), transfer: z.boolean() }).strict()

const term = z.object({ id: z.string().regex(/^MC-[a-zA-Z0-9-]{1,30}$/u), title: short, definition: text, example: text,
  distinction: text }).strict()

const goldMeta = { evidenceId: id, reviewer: short, note: text, adjudicates: z.boolean(), blind: z.literal(true) }
const gold = z.discriminatedUnion('kind', [
  z.object({ ...goldMeta, kind: z.literal('item'), releaseId: id, verdict: z.enum(['correct', 'incorrect', 'ungradable']), misconception: short.optional() }).strict(),
  z.object({ ...goldMeta, kind: z.literal('mastery'), level: z.number().int().min(0).max(5) }).strict(),
])
const command = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('record-gold'), gold }).strict(),
  z.object({ kind: z.literal('export-ledgers') }).strict(),
  z.object({ kind: z.literal('confirm-scope'), selected: id, scope: z.enum(['knowledge', 'chapter', 'core', 'course', 'remaining', 'selection']), selectedIds: z.array(id).max(200).optional(),
    sourceVersion: short.optional(), mode: z.enum(['closed', 'open', 'practice']), confirmDelivery: z.boolean() }).strict(),
  z.object({ kind: z.literal('review-plan'), knowledgeId: id, plan: planSettings }).strict(),
  z.object({ kind: z.literal('mark-insufficient'), knowledgeId: id, reason: text }).strict(),
  z.object({ kind: z.literal('confirm-terms'), reviewer: short, terms: z.array(term).max(12) }).strict(),
  z.object({ kind: z.literal('add-question'), knowledgeId: id, draft: assessmentDraftSchema, replaces: id.optional() }).strict(),
  z.object({ kind: z.literal('import-question'), knowledgeId: id, path: z.string().min(1).max(1000) }).strict(),
  z.object({ kind: z.literal('prepare-questions'), knowledgeId: id }).strict(),
  z.object({ kind: z.enum(['blind-review', 'inspect-question']), knowledgeId: id, questionId: id }).strict(),
  z.object({ kind: z.enum(['start-attempt', 'schedule-recheck']), knowledgeId: id, purpose: text.optional(), allowSeen: z.boolean().optional() }).strict(),
  z.object({ kind: z.enum(['release-question', 'pause-attempt', 'resume-attempt', 'finish-attempt']), attemptId: id }).strict(),
  z.object({ kind: z.literal('submit-answer'), attemptId: id, releaseId: id, answer: z.string().max(16_000), skipped: z.boolean(),
    confidence, reason: z.string().max(4000).optional(), block: z.string().max(1000).optional(), help: z.boolean() }).strict(),
  z.object({ kind: z.literal('submit-observation'), attemptId: id, releaseId: id, text: z.string().max(4000),
    skipped: z.boolean() }).strict(),
  z.object({ kind: z.literal('review-answer'), attemptId: id, releaseId: id, reviewer: short, coverage,
    supports: z.enum(['understand', 'explain', 'none']), note: text }).strict(),
  z.object({ kind: z.enum(['freeze-round', 'close-round', 'preview-feedback']) }).strict(),
  z.object({ kind: z.literal('invalidate-question'), questionId: id, reason: text }).strict(),
  z.object({ kind: z.literal('withdraw-evidence'), evidenceId: id, reason: text }).strict(),
  z.object({ kind: z.literal('publish-feedback'), previewId: id }).strict(),
])

export const assessmentEnvelope = z.object({ operationId: z.uuid(), expectedRevision: z.number().int().nonnegative(), command })

export const assessmentReviewOutput = z.object({ answer: text, explanation: text }).strict()
export const assessmentAlignmentOutput = z.object({
  aligned: z.boolean(), explanation: text, transferVerified: z.boolean().optional(),
}).strict()
const optionalText = text.optional().catch(undefined)
const optionalShort = short.optional().catch(undefined)
const optionalMethod = method.optional().catch(undefined)
const plan = planSettings.shape
const assessmentAuthorPlan = z.object({
  method: optionalMethod, secondary: optionalMethod, goal: optionalText, counterexample: optionalText, disproof: optionalText,
  observations: plan.observations.optional().catch(undefined), prerequisite: plan.prerequisite.optional().catch(undefined),
  references: plan.references.optional().catch(undefined), sourceRisk: optionalText,
}).catch({})

export const assessmentAuthorOutput = z.object({
  plan: assessmentAuthorPlan, questions: z.array(z.unknown()).min(1),
})

const decimal = z.union([short, z.number().transform(value => String(value))])
const authoredRule = z.discriminatedUnion('kind', [
  choiceRule,
  numberRule.extend({ expected: decimal, tolerance: decimal.default('0'), toleranceKind: numberRule.shape.toleranceKind.default('absolute'),
    unit: optionalShort }),
  openRule.extend({ points: z.array(text).min(1), followup: optionalText }),
])

export const assessmentAuthoredDraft = assessmentDraftSchema.extend({
  title: optionalShort, options: z.array(z.object({ id, label: text })).max(6).default([]), rule: authoredRule,
  representation: optionalShort, family: optionalShort, source: short.optional(), rationale: optionalText,
  requiresReason: z.boolean().default(false).catch(false), transfer: z.boolean().default(false).catch(false),
}).strip()
