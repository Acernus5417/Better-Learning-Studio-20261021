import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-workspace'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  parseCourseDocument, STUDY_DISPLAY_CONTROLS, STUDY_DISPLAY_RESULT, STUDY_DISPLAY_TOOL, STUDY_MEDIA_TYPES, STUDY_PAGE_TYPE,
  STUDY_VISUAL_FENCE, STUDY_VISUAL_ID, type CourseNode, type CourseStudyDisplays, type StudyMediaType,
} from '@deepseek-ai/dsh-util-course-document'
import { z } from 'zod'
import { CourseLibraryError, type CourseLibrary } from './course-library.ts'
import { studyPageHeaders } from './course-demo.ts'

const mediaBytes = 8 * 1024 * 1024
const displayBytes = 32 * 1024 * 1024
const frameLimit = 120
const controls = z.enum(STUDY_DISPLAY_CONTROLS)
const frame = z.union([
  z.object({ path: z.string().min(1), label: z.string().optional() }).strict(),
  z.object({ svg: z.string().min(1), label: z.string().optional() }).strict(),
])
const displaySchema = z.object({
  courseId: z.string(), title: z.string().optional(),
  id: z.string().regex(STUDY_VISUAL_ID).optional(), page: z.string().optional(),
  frames: z.array(z.object({ asset: z.string(), label: z.string() })).max(frameLimit),
  controls, intervalMs: z.number().int().min(40).max(30_000),
})
const published = displaySchema.extend({ resultSeq: z.number().int() })
const placedDisplay = published.extend({ referenceStep: z.number().int().optional() })
const wireSchema: z.ZodType<CourseStudyDisplays> = z.record(z.string(), z.array(placedDisplay))
const stateSchema = z.object({
  learning: z.boolean(),
  displays: z.record(z.string(), z.array(published)),
  answer: z.record(z.string(), z.object({ step: z.number().int(), refs: z.array(z.string()) })),
})

function referenceIds(text: string): string[] {
  if (!text.includes(STUDY_VISUAL_FENCE)) return []
  const refs: string[] = []
  function collect(nodes: readonly CourseNode[]): void {
    for (const node of nodes) {
      if (node.type === 'code' && node.lang === STUDY_VISUAL_FENCE) {
        const id = node.value?.trim() ?? ''
        if (STUDY_VISUAL_ID.test(id)) refs.push(id)
      }
      if (node.children !== undefined) collect(node.children)
    }
  }
  collect(parseCourseDocument(text).nodes)
  return refs
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    courseStudyDisplays: z.infer<typeof stateSchema>
  }
}

function isMedia(type: string): type is StudyMediaType {
  return Object.values(STUDY_MEDIA_TYPES).some(value => value === type)
}

function checkSvg(data: Uint8Array): void {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
  if (!/^\s*(?:<\?xml[^?]*\?>\s*)?<svg\b/iu.test(text) || /<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(text)) {
    throw new CourseLibraryError('SVG requires a self-contained SVG document', 400)
  }
}

/** Register one reusable publishing tool and a durable turn-level display feed. */
export function installCourseStudyDisplay(ctx: Context, library: CourseLibrary): (agent: Agent) => void {
  ctx.effect(() => ctx.sessionProjections.register({
    key: 'courseStudyDisplays', stateVersion: 3, stateSchema,
    init: header => ({ learning: header.agentPreset === 'better-learning-study', displays: {}, answer: {} }),
    apply: (state, event) => {
      if (!state.learning) return state
      if (event.type === 'assistant/message') {
        const texts = event.data.message.content.flatMap(block => block.type === 'text' && block.text.trim() ? [block.text] : [])
        if (texts.length === 0) return state
        return { ...state, answer: { ...state.answer, [String(event.data.turn)]: {
          step: event.data.step, refs: texts.flatMap(referenceIds),
        } } }
      }
      if (event.type !== 'tool/result' || event.data.message.isError) return state
      const parsed = z.object({ kind: z.literal(STUDY_DISPLAY_RESULT), display: displaySchema }).safeParse(event.data.meta)
      if (!parsed.success) return state
      const turn = String(event.data.turn)
      const display = { ...parsed.data.display, resultSeq: event.seq }
      const previous = state.displays[turn] ?? []
      const retained = display.id === undefined ? previous : previous.filter(item => item.id !== display.id)
      return { ...state, displays: { ...state.displays, [turn]: [...retained, display] } }
    },
    wire: {
      viewSchema: wireSchema,
      view: state => Object.fromEntries(Object.entries(state.displays).map(([turn, displays]) => {
        const answer = state.answer[turn]
        return [turn, displays.map(display => display.id !== undefined && answer?.refs.includes(display.id)
          ? { ...display, referenceStep: answer.step } : display)]
      })),
    },
  }), 'course: study displays')

  const show = defineTool({
    name: STUDY_DISPLAY_TOOL,
    description: 'Publish an inline visual for the current learning reply. Supply a unique id and place that id in a standalone study-visual fenced block at the matching point in the reply. Supply either image/SVG frames or a self-contained HTML page for live interaction.',
    parameters: {
      title: { type: 'string' },
      id: { type: 'string', required: true, description: 'Unique within this reply, lowercase letters, numbers and hyphens; starts with a letter. Copy it exactly into the study-visual fence.' },
      html: { type: 'string', description: 'Self-contained HTML with inline CSS and JavaScript. Use single quotes for HTML attributes where practical so the JSON string needs fewer escapes.' },
      frames: { type: 'array', description: 'Ordered images. Supply either a course-relative path or an SVG document for each frame.', items: { oneOf: [
        { type: 'object', additionalProperties: false, properties: {
          path: { type: 'string', required: true }, label: { type: 'string' },
        } },
        { type: 'object', additionalProperties: false, properties: {
          svg: { type: 'string', required: true, description: 'Complete SVG. Use single quotes for XML attributes where practical.' },
          label: { type: 'string' },
        } },
      ] } },
      controls: { type: 'string', enum: STUDY_DISPLAY_CONTROLS,
        description: 'Use steps (default) for ordered discrete states and playback to add play and pause to step arrows. Use choices for named alternatives and slider for sampled continuous parameters.' },
      intervalMs: { type: 'number', description: 'Frame duration for playback, in milliseconds.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { display: { type: 'json', required: true } } },
      render: () => [{ type: 'text', text: 'Visual media displayed in the learning conversation.' }],
      presentationMeta: (_args, output) => ({ kind: STUDY_DISPLAY_RESULT, display: output.display }),
    },
    execute: async (args, execution) => {
      const agent = execution.agent
      if (agent === undefined || ctx.agents.get(agent.id) !== agent) throw new CourseLibraryError('A live learning Session is required', 403)
      const course = (await library.list()).find(item => item.learningSessionId === agent.id)
      const workspace = ctx.workspaceRegistry.list().find(item => item.id === course?.workspaceId)
      if (course === undefined || workspace?.path !== agent.session.header.cwd) throw new CourseLibraryError('Learning Session course binding changed', 403)
      const id = z.string().regex(STUDY_VISUAL_ID).parse(args.id)
      const identity = { id, ...(args.title === undefined ? {} : { title: args.title }) }
      if (args.html !== undefined) {
        if (args.frames !== undefined) throw new CourseLibraryError('Supply HTML or frames, not both', 400)
        const data = new TextEncoder().encode(args.html)
        if (data.byteLength > mediaBytes || !/^\s*(?:<!doctype html>\s*)?<html(?:\s|>)/iu.test(args.html))
          throw new CourseLibraryError('Provide a self-contained HTML document up to 8 MiB', 400)
        const page = await library.saveStudyMedia(course.id, data, STUDY_PAGE_TYPE)
        return { display: { ...identity, courseId: course.id, frames: [], page, controls: 'steps', intervalMs: 800 } }
      }
      const frames = z.array(frame).min(1).max(frameLimit).parse(args.frames)
      const duration = z.number().int().min(40).max(30_000).parse(args.intervalMs ?? 800)
      const media: { data: Uint8Array; type: StudyMediaType; label: string }[] = []
      let bytes = 0
      for (const source of frames) {
        execution.signal.throwIfAborted()
        const image = 'svg' in source
          ? { data: new TextEncoder().encode(source.svg), type: 'image/svg+xml' }
          : await library.asset(course.id, source.path, mediaBytes)
        if (!isMedia(image.type)) throw new CourseLibraryError('Select an image or SVG for the frame', 415)
        bytes += image.data.byteLength
        if (image.data.byteLength > mediaBytes || bytes > displayBytes) throw new CourseLibraryError('Study media exceeds the display size limit', 413)
        if (image.type === 'image/svg+xml') checkSvg(image.data)
        media.push({ ...image, type: image.type, label: source.label ?? '' })
      }
      const published = []
      for (const item of media) {
        execution.signal.throwIfAborted()
        published.push({ asset: await library.saveStudyMedia(course.id, item.data, item.type), label: item.label })
      }
      return { display: { ...identity, courseId: course.id, frames: published, controls: args.controls ?? 'steps', intervalMs: duration } }
    },
  })

  ctx.connection.fetch.register({
    path: '/api/better-learning/study-media', methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const query = new URL(request.url).searchParams
        const media = await library.studyMedia(query.get('id') ?? '', query.get('asset') ?? '')
        if (media.type === STUDY_PAGE_TYPE) return new Response(new Uint8Array(media.data), { headers: studyPageHeaders })
        return new Response(new Uint8Array(media.data), { headers: {
          'Content-Type': media.type,
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        } })
      } catch (error) {
        return new Response(null, { status: error instanceof CourseLibraryError ? error.status : 404 })
      }
    },
  })
  return (agent) => { agent.ctx.effect(() => agent.ctx.tools.register(show), 'course: study media tool') }
}
