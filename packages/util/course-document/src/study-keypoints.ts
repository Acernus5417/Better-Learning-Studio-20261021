/** Selected-course key points shown in a Learning Assistant turn. */
export const STUDY_KEYPOINTS_RESULT = 'study-keypoints'
export const STUDY_KEYPOINT_KINDS = ['definition', 'mechanism', 'condition', 'procedure', 'fact', 'caution', 'open_question'] as const
export const STUDY_KEYPOINT_IMPORTANCE = ['high', 'medium', 'low'] as const

export interface KeypointRange {
  readonly start: number
  readonly end: number
  readonly unit: 'utf16' | 'codepoint'
  readonly origin: 'document'
  readonly end_exclusive: true
}

export interface KeypointEvidence {
  readonly id: string
  readonly quote: string
  readonly source_role: 'primary'
  readonly locator: { readonly block_id: string | null; readonly anchor: string | null; readonly range: KeypointRange }
  readonly match: { readonly status: 'exact'; readonly method: 'substring'; readonly occurrences_in_unit: number }
}

export interface StudyKeypoint {
  readonly id: string
  readonly title: string
  readonly claim: string
  readonly kind: typeof STUDY_KEYPOINT_KINDS[number]
  readonly importance: typeof STUDY_KEYPOINT_IMPORTANCE[number]
  readonly source_state: 'exact'
  readonly support_state: 'not_checked'
  readonly knowledge_id: string | null
  readonly evidences: readonly KeypointEvidence[]
}

interface KeypointResponseV1 {
  readonly schema_version: 1
  readonly id: string
  readonly course_id: string
  readonly invocation: { readonly channel: 'selection_toolbar'; readonly message_id: string }
  readonly source: {
    readonly path: string
    readonly version: string
    readonly trigger_range: KeypointRange
    readonly evidence_ranges: readonly KeypointRange[]
    readonly scope_policy: 'selected_topic_with_bounded_context'
  }
  readonly topic: { readonly title: string; readonly selected_text: string; readonly block_ids: readonly string[] }
  readonly summary: { readonly text: string | null; readonly point_ids: readonly string[] }
  readonly points: readonly StudyKeypoint[]
  readonly coverage: {
    readonly units_total: number
    readonly units_processed: number
    readonly units_failed: number
    readonly visual_gaps: number
  }
  readonly display: {
    readonly status: 'completed' | 'partial' | 'failed'
    readonly warnings: readonly string[]
    readonly can_expand: boolean
  }
  readonly card_action: { readonly available: false; readonly reason: string }
}

export const STUDY_WEB_CHECKS = ['searched', 'no_results', 'unavailable'] as const

export interface KeypointWebSource {
  readonly url: string
  readonly title: string
}

export interface ExplainedStudyKeypoint extends Omit<StudyKeypoint, 'source_state'> {
  readonly source_state: 'exact' | 'needs_check'
  readonly web_sources: readonly KeypointWebSource[]
}

export interface KeypointResponseV2 extends Omit<KeypointResponseV1, 'schema_version' | 'points' | 'card_action'> {
  readonly schema_version: 2
  readonly points: readonly ExplainedStudyKeypoint[]
  readonly web_check: typeof STUDY_WEB_CHECKS[number]
}

export type KeypointResponse = KeypointResponseV1 | KeypointResponseV2

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    courseKeypoints: Readonly<Record<string, KeypointResponse>>
  }
}
