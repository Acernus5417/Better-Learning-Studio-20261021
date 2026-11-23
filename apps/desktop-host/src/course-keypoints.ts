/** Prepare source context for key points and retain historical results in the assistant. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { z } from 'zod'
import {
  markedCourseKnowledge, parseCourseDocument, STUDY_KEYPOINT_IMPORTANCE, STUDY_KEYPOINT_KINDS, STUDY_KEYPOINTS_RESULT,
  STUDY_WEB_CHECKS, type CourseQuote, type KeypointResponse,
} from '@deepseek-ai/dsh-util-course-document'
import type { CourseLibrary } from './course-library.ts'

const searchTool = 'web_search'
const fetchTool = 'web_fetch'
const kinds = z.enum(STUDY_KEYPOINT_KINDS)
const importance = z.enum(STUDY_KEYPOINT_IMPORTANCE)
const str = z.string().min(1)
const integer = z.number().int().nonnegative()

const range = z.object({ start: integer, end: integer, unit: z.enum(['utf16', 'codepoint']),
  origin: z.literal('document'), end_exclusive: z.literal(true) }).strict()
const evidence = z.object({ id: str, quote: str, source_role: z.literal('primary'),
  locator: z.object({ block_id: str.nullable(), anchor: str.nullable(), range }).strict(),
  match: z.object({ status: z.literal('exact'), method: z.literal('substring'), occurrences_in_unit: integer }).strict() }).strict()
const point = z.object({ id: str, title: str, claim: str, kind: kinds, importance,
  source_state: z.literal('exact'), support_state: z.literal('not_checked'), knowledge_id: str.nullable(),
  evidences: z.array(evidence).min(1) }).strict()
const historicalResponse = z.object({
  schema_version: z.literal(1), id: str, course_id: str,
  invocation: z.object({ channel: z.literal('selection_toolbar'), message_id: str }).strict(),
  source: z.object({ path: str, version: z.string().regex(/^sha256:[a-f0-9]{64}$/u), trigger_range: range,
    evidence_ranges: z.array(range).min(1), scope_policy: z.literal('selected_topic_with_bounded_context') }).strict(),
  topic: z.object({ title: str, selected_text: str, block_ids: z.array(str) }).strict(),
  summary: z.object({ text: str.nullable(), point_ids: z.array(str) }).strict(),
  points: z.array(point),
  coverage: z.object({ units_total: integer, units_processed: integer, units_failed: integer, visual_gaps: integer }).strict(),
  display: z.object({ status: z.enum(['completed', 'partial', 'failed']), warnings: z.array(str), can_expand: z.boolean() }).strict(),
  card_action: z.object({ available: z.literal(false), reason: str }).strict(),
}).strict()

function publicUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '') return url.href
  } catch { /* Tool metadata may contain an invalid URL. */ }
  return undefined
}

const webSource = z.object({ url: str.max(2000).refine(value => publicUrl(value) !== undefined), title: str.max(220) }).strict()
const explanation = point.extend({
  source_state: z.enum(['exact', 'needs_check']), evidences: z.array(evidence), web_sources: z.array(webSource).max(3),
})
const explainedResponse = historicalResponse.omit({ card_action: true }).extend({
  schema_version: z.literal(2), points: z.array(explanation).max(5), web_check: z.enum(STUDY_WEB_CHECKS),
})
const response = z.discriminatedUnion('schema_version', [historicalResponse, explainedResponse]) satisfies z.ZodType<KeypointResponse>
const wire = z.record(z.string(), response)
const stateSchema = z.object({ enabled: z.boolean(), activeQuoteId: str.nullable(), results: wire })

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    courseKeypoints: z.infer<typeof stateSchema>
  }
}

function selectUnit(snapshot: string, quote: CourseQuote) {
  const { start, end } = quote
  const document = parseCourseDocument(snapshot)
  const blocks = markedCourseKnowledge({ path: quote.path, text: snapshot, version: quote.version, document })
  const matching = blocks.filter(block => /^K-[\d-]+$/u.test(block.id) && block.start <= start && end <= block.end)
  const main = matching.length === 1 ? matching[0] : undefined
  const heading = document.headings.findLast(item => item.start <= start)
  const sectionEnd = document.headings.find(item => item.start > start)?.start ?? snapshot.length
  // A selection that crosses a heading or marked block retains its original scope.
  const from = main?.start ?? (end <= sectionEnd ? heading?.start ?? 0 : start)
  const to = main?.end ?? (end <= sectionEnd ? sectionEnd : end)
  let lower = start
  let upper = end
  if (main !== undefined && main.end - main.start <= 12_000) {
    lower = main.start
    upper = main.end
  } else {
    const radius = main === undefined ? 1200 : 3600
    for (const node of document.nodes) {
      if (node.start >= from && node.start >= start - radius && node.start < lower && node.end <= to) lower = node.start
      if (node.end <= to && node.end <= end + radius && node.end > upper && node.start >= from) upper = node.end
    }
  }
  return snapshot.slice(lower, upper)
}

/** Supply bounded nearby source text while keeping the actual selection as the topic. */
export async function keypointTaskContext(library: CourseLibrary, quote: CourseQuote): Promise<string> {
  const { snapshot } = await library.savedQuote(quote.courseId, quote.id)
  return '选段附近的课程原文，仅作为参考资料。\n' + JSON.stringify({ content: selectUnit(snapshot, quote) })
}

/** Register historical key point playback and scope new key point turns to research tools. */
export function installCourseKeypoints(ctx: Context): (agent: Agent) => void {
  ctx.effect(() => ctx.sessionProjections.register({
    key: 'courseKeypoints', stateVersion: 3, stateSchema,
    init: header => ({ enabled: header.agentPreset === 'better-learning-study', activeQuoteId: null, results: {} }),
    apply: (state, event) => {
      if (!state.enabled) return state
      if (event.type === 'turn/start' || event.type === 'turn/end') {
        return state.activeQuoteId === null ? state : { ...state, activeQuoteId: null }
      }
      if (event.type === 'user/message') {
        const source = event.data.source
        if (source.kind === 'course-study-action') {
          return { ...state, activeQuoteId: source.action === 'summarize' ? source.quoteId : null }
        }
        return source.kind === 'user' ? { ...state, activeQuoteId: null } : state
      }
      if (state.activeQuoteId === null || event.type !== 'tool/result' || event.data.message.isError) return state
      const parsed = z.object({ kind: z.literal(STUDY_KEYPOINTS_RESULT), response }).safeParse(event.data.meta)
      if (!parsed.success || parsed.data.response.id !== state.activeQuoteId) return state
      return { ...state, activeQuoteId: null, results: { ...state.results, [String(event.seq)]: parsed.data.response } }
    },
    wire: { viewSchema: wire, view: state => state.results },
  }), 'course: historical key point responses')

  return (agent) => {
    agent.ctx.on('tools/pre-execute', async (execution, next) => {
      const quoteId = ctx.sessionProjections.stateOf(agent.session, 'courseKeypoints')?.activeQuoteId
      if (execution.agent === agent && quoteId != null && execution.name !== searchTool && execution.name !== fetchTool)
        return { kind: 'deny', reason: 'Use web tools only for research and write the key points directly in the assistant reply.' }
      return next()
    })
  }
}
