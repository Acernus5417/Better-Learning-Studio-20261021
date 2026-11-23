/** One transaction owner for the course assessment ledger. */
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type {
  AssessmentCommandResult, AssessmentConfidence, AssessmentCoverage,
  AssessmentGold, AssessmentKnowledgeRef, AssessmentMode, AssessmentPhase, AssessmentPlanInput, AssessmentQuestionDraft,
  AssessmentQuestionStatus, AssessmentTerm,
} from '@deepseek-ai/dsh-util-course-document'
import { CourseLibraryError } from './course-library.ts'

export class AssessmentError extends CourseLibraryError {
  constructor(readonly code: string, message: string, status = 409) { super(message, status) }
}

export interface AssessmentSource extends AssessmentKnowledgeRef {
  readonly body: string
  readonly chapterTitle: string
  readonly start: number
  readonly end: number
  readonly basis: string
  readonly canonical: boolean
  readonly core: boolean
  readonly directory: string
  readonly prerequisites: readonly string[]
  readonly evidence: readonly { path: string; anchor: string; body: string }[]
}

export interface TargetRecord extends AssessmentSource {
  evidence: AssessmentSource['evidence']
  plan?: AssessmentPlanInput
  preparedQuestionIds?: string[]
  insufficient?: string
}

export interface PrivateQuestion extends AssessmentQuestionDraft {
  readonly id: string
  readonly number: number
  readonly version: number
  readonly knowledgeId: string
  readonly basis: string
  readonly roundId: string
  readonly terms: readonly AssessmentTerm[]
  readonly author?: string
  readonly createdAt: string
  readonly supersedes?: string
  readonly publicPath?: string
  status: AssessmentQuestionStatus
  /** Prior versions may contain authored audit decisions. */
  readonly reviews?: readonly { readonly independentTask: boolean }[]
  blind?: QuestionCheck
}

export type QuestionCheck =
  | { status: 'independent' | 'disagreement'; model: string; solve: string; align: string; time: string; transferVerified?: boolean }
  | { status: 'unavailable'; time: string }

export interface FinalAnswer {
  readonly raw: string
  readonly skipped: boolean
  readonly confidence: AssessmentConfidence
  readonly reason?: string
  readonly block?: string
  readonly help: boolean
  readonly time: string
}

export interface ReleaseRecord {
  readonly id: string
  readonly questionId: string
  readonly issuedAt: string
  readonly seenBefore: boolean
  answer?: FinalAnswer
  followup?: 'pending' | 'settled'
  observation?: { text: string; skipped: boolean; time: string }
  review?: { reviewer: string; coverage: AssessmentCoverage; supports: 'understand' | 'explain' | 'none'; note: string; time: string }
}

export interface AttemptRecord {
  readonly id: string
  readonly knowledgeId: string
  readonly basis: string
  readonly plan: AssessmentPlanInput
  readonly ruleVersion?: 2
  readonly questionIds: readonly string[]
  readonly recheck: boolean
  readonly purpose?: string
  readonly formal: boolean
  readonly limitation?: string
  readonly createdAt: string
  releases: ReleaseRecord[]
  status: 'ready' | 'answering' | 'paused' | 'finished'
  finishedAt?: string
  interruptions: { at: string; status: 'paused' | 'resumed' }[]
  evidenceId?: string
}

export interface RoundRecord {
  readonly id: string
  readonly ordinal: number
  readonly mode: AssessmentMode
  readonly admission: 'formal' | 'limited'
  readonly basis: string
  readonly createdAt: string
  readonly targets: TargetRecord[]
  readonly remaining: readonly string[]
  phase: AssessmentPhase
  attempts: AttemptRecord[]
  currentAttempt?: string
}

export interface EvidenceRecord {
  readonly id: string
  readonly roundId: string
  readonly attemptId?: string
  readonly knowledgeId: string
  readonly basis: string
  readonly title: string
  readonly time: string
  readonly ruleVersion: 1 | 2
  readonly result: 'confirmed' | 'failed' | 'observed' | 'insufficient'
  readonly reason: string
  readonly next: string
  readonly risk: boolean
  readonly representations: readonly string[]
  readonly families: readonly string[]
  readonly transfer: boolean
  readonly reversal: boolean
  readonly openSupport?: 'understand' | 'explain'
  readonly items: readonly { questionId: string; releaseId: string; verdict: 'correct' | 'incorrect' | 'ungradable'; qualified: boolean; note: string; misconception?: string }[]
}

export interface PublicationRecord {
  readonly id: string
  readonly roundId: string
  readonly path: string
  readonly version: string
  readonly markdown: string
  readonly region: string
  readonly items: Readonly<Record<string, string>>
  readonly evidenceIds: readonly string[]
  status: 'preview' | 'pending' | 'published' | 'expired'
  operationId?: string
  afterVersion?: string
  publishedAt?: string
}

/** Durable domain projection. The journal retains every accepted command and replay receipt. */
export type GoldReview = AssessmentGold & { readonly at: string }

export interface AssessmentLedger {
  readonly schemaVersion: 1
  readonly courseId: string
  revision: number
  rounds: RoundRecord[]
  questions: PrivateQuestion[]
  terms: { readonly version: number; readonly reviewer: string; readonly items: readonly AssessmentTerm[]; readonly time: string }[]
  exposed: { readonly questionId: string; readonly time: string; readonly via: 'delivery' | 'inspection' | 'authoring' | 'import' }[]
  evidence: EvidenceRecord[]
  gold: GoldReview[]
  withdrawals: { readonly evidenceId: string; readonly reason: string; readonly time: string }[]
  publications: PublicationRecord[]
  currentRound?: string
}

export function emptyAssessment(courseId: string): AssessmentLedger {
  return { schemaVersion: 1, courseId, revision: 0, rounds: [], questions: [], terms: [], exposed: [],
    evidence: [], gold: [], withdrawals: [], publications: [] }
}

export function assessmentDigest(text: string): string { return createHash('sha256').update(text).digest('hex') }

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

export function commandDigest(command: unknown): string { return assessmentDigest(canonical(command)) }

/** Open a private ledger without overwriting an unrecognized or incompatible database. */
export function openAssessment(path: string, courseId: string, writable: boolean): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: !writable })
  try {
    db.exec('PRAGMA busy_timeout=1200; PRAGMA trusted_schema=OFF')
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (writable && version === 0) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (db.prepare('PRAGMA user_version').get()?.user_version === 0) {
          if (db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get() !== undefined)
            throw new AssessmentError('ASSESSMENT_STORE_OWNERSHIP', '测验台账目录已有未识别的数据库')
          db.exec(`CREATE TABLE ledger (id INTEGER PRIMARY KEY CHECK(id=1), course TEXT NOT NULL, state TEXT NOT NULL);
            CREATE TABLE operations (id TEXT PRIMARY KEY, digest TEXT NOT NULL, command TEXT NOT NULL, result TEXT NOT NULL, committed TEXT NOT NULL);
            PRAGMA user_version=1`)
          db.prepare('INSERT INTO ledger VALUES (1, ?, ?)').run(courseId, JSON.stringify(emptyAssessment(courseId)))
        }
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
    if (db.prepare('PRAGMA user_version').get()?.user_version !== 1)
      throw new AssessmentError('ASSESSMENT_STORE_VERSION', '当前版本无法读取此测验台账')
    if (db.prepare('SELECT course FROM ledger WHERE id=1').get()?.course !== courseId)
      throw new AssessmentError('ASSESSMENT_STORE_OWNERSHIP', '测验台账属于其他课程')
    return db
  } catch (error) { db.close(); throw error }
}

export function readAssessment(db: DatabaseSync, courseId: string): AssessmentLedger {
  const payload = db.prepare('SELECT state FROM ledger WHERE id=1').get()?.state
  if (typeof payload !== 'string') throw new AssessmentError('ASSESSMENT_STORE_INVALID', '测验台账无法读取')
  const state: unknown = JSON.parse(payload)
  if (state === null || typeof state !== 'object' || !('courseId' in state) || state.courseId !== courseId
    || !('schemaVersion' in state) || state.schemaVersion !== 1 || !('revision' in state) || !Number.isSafeInteger(state.revision)
    || !['rounds', 'questions', 'evidence', 'withdrawals', 'exposed', 'terms', 'publications']
      .every(key => Array.isArray(Reflect.get(state, key))))
    throw new AssessmentError('ASSESSMENT_STORE_INVALID', '测验台账结构无效')
  const ledger = state as AssessmentLedger
  if (!Array.isArray(ledger.gold)) ledger.gold = []
  return ledger
}

export function assessmentReceipt(db: DatabaseSync, id: string, digest: string): AssessmentCommandResult | undefined {
  const row = db.prepare('SELECT digest,result FROM operations WHERE id=?').get(id)
  if (row === undefined) return undefined
  if (row.digest !== digest) throw new AssessmentError('ASSESSMENT_OPERATION_CONFLICT', '同一操作编号已用于不同的提交')
  if (typeof row.result !== 'string') throw new AssessmentError('ASSESSMENT_STORE_INVALID', '操作回执无法读取')
  return JSON.parse(row.result) as AssessmentCommandResult
}

/** Atomically commit a domain mutation and its idempotency receipt. */
export function commitAssessment(db: DatabaseSync, courseId: string, id: string, revision: number, command: unknown,
  apply: (state: AssessmentLedger) => Omit<AssessmentCommandResult, 'revision'>): AssessmentCommandResult {
  const digest = commandDigest(command)
  db.exec('BEGIN IMMEDIATE')
  try {
    const existing = assessmentReceipt(db, id, digest)
    if (existing !== undefined) { db.exec('COMMIT'); return existing }
    const state = readAssessment(db, courseId)
    if (state.revision !== revision) throw new AssessmentError('ASSESSMENT_REVISION_CONFLICT', '测验状态有更新，请刷新后重试')
    const extra = apply(state)
    state.revision++
    const result = { revision: state.revision, ...extra }
    db.prepare('UPDATE ledger SET state=? WHERE id=1').run(JSON.stringify(state))
    db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?, ?)').run(id, digest, canonical(command), JSON.stringify(result), new Date().toISOString())
    db.exec('COMMIT')
    return result
  } catch (error) { db.exec('ROLLBACK'); throw error }
}
