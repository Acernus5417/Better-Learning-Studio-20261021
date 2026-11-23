/** Public commands and answer-safe views for the course assessment workbench. */
export const COURSE_ASSESSMENT_DIRECTORY = '测验反馈'

export type AssessmentMode = 'closed' | 'open' | 'practice'
export type AssessmentMethod = 'objective' | 'structured' | 'dialogue'
export type AssessmentPhase = 'scoped' | 'probing' | 'frozen' | 'recheck' | 'intervened'
export type AssessmentConfidence = 'low' | 'medium' | 'high' | 'unknown'
export type AssessmentQuestionKind = 'choice' | 'number' | 'open'
export type AssessmentQuestionStatus = 'pending' | 'passed' | 'provisional' | 'rejected' | 'withdrawn'
export type AssessmentCoverage = 'observed' | 'absent' | 'unseen'

export interface AssessmentKnowledgeRef {
  readonly id: string
  readonly title: string
  readonly chapter: string
  readonly path: string
  readonly anchor: string
}

export interface AssessmentPlanInput {
  readonly method: AssessmentMethod
  readonly goal: string
  readonly counterexample: string
  readonly disproof: string
  readonly observations: readonly string[]
  readonly prerequisite: 'satisfied' | 'missing' | 'unknown'
  readonly references: readonly string[]
  readonly requiredQuestions: number
  readonly sourceRisk?: string | undefined
  readonly secondary?: AssessmentMethod | undefined
}

type AssessmentPlanSettings = Omit<AssessmentPlanInput, 'method' | 'secondary' | 'requiredQuestions'>

export interface AssessmentOption {
  readonly id: string
  readonly label: string
}

/** Author-only rule, excluded from learner-facing question projections. */
export type AssessmentScoringRule =
  | { readonly kind: 'choice'; readonly correct: string; readonly misconceptions?: Readonly<Record<string, string>> | undefined }
  | { readonly kind: 'number'; readonly expected: string; readonly tolerance: string; readonly toleranceKind: 'absolute' | 'relative'; readonly unit?: string | undefined; readonly conversions?: Readonly<Record<string, string>> | undefined }
  | { readonly kind: 'open'; readonly points: readonly string[]; readonly followup?: string | undefined }

export interface AssessmentQuestionDraft {
  readonly title: string
  readonly prompt: string
  readonly options: readonly AssessmentOption[]
  readonly rule: AssessmentScoringRule
  readonly representation: string
  readonly family: string
  readonly source: string
  readonly rationale: string
  readonly requiresReason: boolean
  readonly transfer: boolean
}

export interface AssessmentTerm {
  readonly id: string
  readonly title: string
  readonly definition: string
  readonly example: string
  readonly distinction: string
}

type AssessmentGoldMeta = {
  readonly evidenceId: string
  readonly reviewer: string
  readonly note: string
  readonly adjudicates: boolean
  readonly blind: true
}
export type AssessmentGold = AssessmentGoldMeta & (
  | { readonly kind: 'item'; readonly releaseId: string; readonly verdict: 'correct' | 'incorrect' | 'ungradable'; readonly misconception?: string | undefined }
  | { readonly kind: 'mastery'; readonly level: number }
)

export type AssessmentCommand =
  | { readonly kind: 'confirm-scope'; readonly selected: string; readonly scope: 'knowledge' | 'chapter' | 'core' | 'course' | 'remaining' | 'selection'; readonly selectedIds?: readonly string[]; readonly sourceVersion?: string; readonly mode: AssessmentMode; readonly confirmDelivery: boolean }
  | { readonly kind: 'review-plan'; readonly knowledgeId: string; readonly plan: AssessmentPlanSettings }
  | { readonly kind: 'mark-insufficient'; readonly knowledgeId: string; readonly reason: string }
  | { readonly kind: 'confirm-terms'; readonly reviewer: string; readonly terms: readonly AssessmentTerm[] }
  | { readonly kind: 'add-question'; readonly knowledgeId: string; readonly draft: AssessmentQuestionDraft; readonly replaces?: string }
  | { readonly kind: 'import-question'; readonly knowledgeId: string; readonly path: string }
  | { readonly kind: 'prepare-questions'; readonly knowledgeId: string }
  | { readonly kind: 'blind-review'; readonly knowledgeId: string; readonly questionId: string }
  | { readonly kind: 'inspect-question'; readonly knowledgeId: string; readonly questionId: string }
  | { readonly kind: 'start-attempt' | 'schedule-recheck'; readonly knowledgeId: string; readonly purpose?: string; readonly allowSeen?: boolean }
  | { readonly kind: 'release-question' | 'pause-attempt' | 'resume-attempt' | 'finish-attempt'; readonly attemptId: string }
  | { readonly kind: 'submit-answer'; readonly attemptId: string; readonly releaseId: string; readonly answer: string; readonly skipped: boolean; readonly confidence: AssessmentConfidence; readonly reason?: string; readonly block?: string; readonly help: boolean }
  | { readonly kind: 'submit-observation'; readonly attemptId: string; readonly releaseId: string; readonly text: string; readonly skipped: boolean }
  | { readonly kind: 'review-answer'; readonly attemptId: string; readonly releaseId: string; readonly reviewer: string; readonly coverage: AssessmentCoverage; readonly supports: 'understand' | 'explain' | 'none'; readonly note: string }
  | { readonly kind: 'freeze-round' | 'close-round' | 'preview-feedback' }
  | { readonly kind: 'invalidate-question'; readonly questionId: string; readonly reason: string }
  | { readonly kind: 'withdraw-evidence'; readonly evidenceId: string; readonly reason: string }
  | { readonly kind: 'publish-feedback'; readonly previewId: string }
  | { readonly kind: 'record-gold'; readonly gold: AssessmentGold }
  | { readonly kind: 'export-ledgers' }

export interface AssessmentQuestionView {
  readonly id: string
  readonly version: number
  readonly title: string
  readonly kind: AssessmentQuestionKind
  readonly status: AssessmentQuestionStatus
  readonly blind: 'none' | 'independent' | 'disagreement' | 'unavailable'
  readonly reviewerNote?: string
  readonly publicPath?: string
}

export interface AssessmentPromptView {
  readonly releaseId: string
  readonly kind: AssessmentQuestionKind
  readonly prompt: string
  readonly options: readonly AssessmentOption[]
  readonly unit?: string
  readonly requiresReason: boolean
  readonly dialogue?: boolean
  readonly ordinal: number
  readonly total: number
}

export interface AssessmentAttemptView {
  readonly id: string
  readonly knowledgeId: string
  readonly status: 'ready' | 'answering' | 'paused' | 'finished'
  readonly recheck: boolean
  readonly formal: boolean
  readonly limitation?: string
  readonly completed: number
  readonly total: number
  readonly next?: AssessmentPromptView
  readonly followup?: { readonly releaseId: string; readonly dialogue?: { readonly answer: string; readonly prompt: string } }
  readonly review: readonly { readonly id: string; readonly answer: string; readonly reason?: string; readonly reviewed: boolean }[]
}

export interface AssessmentMasteryView {
  readonly knowledgeId: string
  readonly title: string
  readonly level: number
  readonly confidence: 'low' | 'medium' | 'high'
  readonly confirmations: number
  readonly evidenceId?: string
  readonly result: 'confirmed' | 'failed' | 'observed' | 'insufficient'
  readonly reason: string
  readonly next: string
  readonly date: string
}

export interface AssessmentRoundView {
  readonly id: string
  readonly phase: AssessmentPhase
  readonly mode: AssessmentMode
  readonly nextCount: number
  readonly targets: readonly (AssessmentKnowledgeRef & {
    readonly plan?: AssessmentPlanInput
    readonly questions: readonly AssessmentQuestionView[]
    readonly insufficient?: string
    readonly settled: boolean
  })[]
  readonly attempt?: AssessmentAttemptView
  readonly reviewAttempts: readonly AssessmentAttemptView[]
}

export interface AssessmentFeedbackView {
  readonly id: string
  readonly path: string
  readonly version: string
  readonly markdown: string
  readonly pending: boolean
}

export interface AssessmentView {
  readonly revision: number
  readonly admission: { readonly status: 'formal' | 'limited' | 'blocked'; readonly reasons: readonly string[] }
  readonly knowledge: readonly AssessmentKnowledgeRef[]
  readonly round?: AssessmentRoundView
  readonly mastery: readonly AssessmentMasteryView[]
  readonly terms: readonly AssessmentTerm[]
  readonly preview?: AssessmentFeedbackView
  readonly lastPublished?: string
  readonly questionFiles: readonly { readonly path: string; readonly knowledgeId: string }[]
}

export interface AssessmentCommandResult {
  readonly revision: number
  readonly review?: { readonly question: AssessmentQuestionDraft; readonly exposed: true }
  readonly publication?: { readonly path: string; readonly version: string }
  readonly exported?: { readonly path: string; readonly files: number }
}

/** Repeat the same preparation request to obtain its progress or committed result. */
export type AssessmentPreparationReply =
  | { readonly pending: true }
  | { readonly pending: false; readonly result: AssessmentCommandResult }

export interface AssessmentReport {
  readonly rounds: number
  readonly issued: number
  readonly submitted: number
  readonly uncertainDelivery: number
  readonly formal: number
  readonly verified: number
  readonly effectiveRate: number | null
  readonly grades: { readonly correct: number; readonly incorrect: number; readonly ungradable: number }
  readonly independentGold: number
  readonly agreement: number | null
  readonly exposureExcluded: number
  readonly diagnostics: { readonly gold: number; readonly classified: number; readonly matched: number }
  readonly masteryAgreement: { readonly gold: number; readonly exact: number; readonly adjacent: number }
  readonly status: 'exploratory' | 'eligible'
}
