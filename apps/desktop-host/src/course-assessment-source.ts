/** Resolve authoritative course blocks and a repeatable admission basis. */
import { assessmentChapters, assessmentSource, createCourseLinkResolver, type AssessmentTarget, type CourseFileContent } from '@deepseek-ai/dsh-util-course-document'
import { CourseLibrary, CourseLibraryError } from './course-library.ts'
import { AssessmentError, assessmentDigest, type AssessmentSource } from './course-assessment-store.ts'

export interface AssessmentCourse {
  readonly id: string
  readonly version?: string
  readonly sources: readonly AssessmentSource[]
  readonly basis: string
  readonly delivery: 'accepted' | 'unknown' | 'blocked'
  readonly reasons: readonly string[]
}

const canonicalPath = '课程文档/知识内容.md'
const digest = (body: string): string => assessmentDigest(body.replaceAll('\r\n', '\n').trim())
const semanticText = (text: string): string => text.replace(/<!-- BL-REL:BEGIN[^>]*-->[\s\S]*?<!-- BL-REL:END[^>]*-->/gu, '')
const anchorId = (anchor: string): string => anchor.replace(/^\^/u, '')

function blockSources(file: CourseFileContent, canonical: boolean): AssessmentSource[] {
  const found = assessmentChapters(file).flatMap(chapter => chapter.knowledge.map(block => ({ chapter, block })))
  const counts = new Map<string, number>()
  for (const { block } of found) counts.set(block.id, (counts.get(block.id) ?? 0) + 1)
  const starts = new Map<string, number>()
  const code = file.document.nodes.filter(node => node.type === 'code')
  for (const marker of file.text.matchAll(/^[ \t]*<!--\s*BL-K:BEGIN\s+(K-[0-9-]+)\s*-->[ \t]*\r?$/gmu)) {
    if (code.some(node => node.start <= marker.index && marker.index < node.end)) continue
    const id = marker[1] ?? ''
    starts.set(id, (starts.get(id) ?? 0) + 1)
  }
  const result: AssessmentSource[] = []
  for (const { chapter, block } of found) {
    if (!/^K-[0-9-]+$/u.test(block.id) || counts.get(block.id) !== 1 || (starts.get(block.id) ?? 0) > 1) continue
    const anchors = file.document.blocks.filter(anchor => anchor.id === block.id)
    const tagged = starts.get(block.id) === 1 && anchors.length === 1 && (anchors[0]?.start ?? -1) >= block.start
      && (anchors[0]?.end ?? Infinity) <= block.end
    if (starts.get(block.id) === 1 && !tagged) continue
    const raw = file.text.slice(block.start, block.end)
    const direct = file.document.links.filter(link => link.start >= block.start && link.start < block.end)
    const dependencyLines = raw.split(/\r?\n/u).filter(line => /DEP\.prerequisite|前置知识|先修知识/u.test(line))
    const prerequisites = [...new Set(dependencyLines.flatMap(line => [...line.matchAll(/#\^?(K-[0-9-]+)/gu)].map(match => match[1] ?? '')))]
      .filter(id => id !== block.id)
    const core = direct.some(link => /^KP-/u.test(anchorId(link.anchor)) && /(?:^|\/)核心知识点(?:\.md)?$/u.test(link.target))
    const body = semanticText(raw).trim()
    if (body.length === 0) continue
    result.push({ id: block.id, title: block.title, chapter: chapter.id, chapterTitle: chapter.title, start: block.start, end: block.end,
      path: file.path, anchor: tagged ? `^${block.id}` : block.id,
      body, basis: digest(body), canonical: canonical && tagged, core, directory: block.directory, prerequisites, evidence: [] })
  }
  const byId = new Map(result.map(source => [source.id, source]))
  return result.map(source => ({ ...source, basis: digest(JSON.stringify([source.basis, source.core,
    source.prerequisites.map(id => [id, byId.get(id)?.basis ?? null])])) }))
}

export async function readAssessmentCourse(library: CourseLibrary, id: string): Promise<AssessmentCourse> {
  async function readOptional(path: string): Promise<CourseFileContent | undefined> {
    try { return await library.read(id, path) }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    }
  }
  const [delivered, working, flags] = await Promise.all([
    readOptional(canonicalPath), readOptional('知识内容.md'), library.assessmentDelivery(id),
  ])
  let file = delivered ?? working
  if (file === undefined) {
    const alternate = assessmentSource((await library.overview(id)).files)
    if (alternate !== '') file = await readOptional(alternate)
  }
  if (file === undefined) return { id, sources: [], basis: '', delivery: 'blocked', reasons: ['课程缺少可读取的知识内容.md'] }
  const path = file.path
  const reasons: string[] = []
  let delivery: AssessmentCourse['delivery'] = flags
  if (delivered !== undefined && working !== undefined) {
    if (digest(working.text) !== digest(file.text)) {
      reasons.push('根目录与交付目录的知识正文不同，请核实使用的交付版本')
      delivery = 'blocked'
    }
  }
  if (flags === 'blocked') reasons.push('课程当前有未完成或返工的交付记录')
  if (path !== canonicalPath) {
    if (delivery === 'accepted') delivery = 'unknown'
    reasons.push('目前只找到非正式交付路径，限范围学习自测')
  }
  const sources = blockSources(file, path === canonicalPath)
  if (sources.length === 0) reasons.push('没有找到唯一且可回查的 K 锚点')
  if (flags === 'unknown') reasons.push('原打包回执不可核，请确认这是交付副本')
  return { id, version: file.version, sources, basis: digest(JSON.stringify(sources.map(source => [source.id, source.basis]))),
    delivery: sources.length === 0 ? 'blocked' : delivery, reasons }
}

/** Map an exact source selection to the same knowledge identities used by the tree and canvas. */
export async function resolveAssessmentSelection(library: CourseLibrary, courseId: string, pick: {
  path: string
  version: string
  start: number
  end: number
}): Promise<AssessmentTarget[]> {
  const [file, course] = await Promise.all([library.read(courseId, pick.path, true), readAssessmentCourse(library, courseId)])
  if (file.version !== pick.version || !Number.isInteger(pick.start) || !Number.isInteger(pick.end)
    || pick.start < 0 || pick.start >= pick.end || pick.end > file.text.length)
    throw new AssessmentError('ASSESSMENT_SCOPE_STALE', '所选正文已变化，请重新划选')
  const ids = new Set(course.sources.filter(item => item.path === file.path && item.start < pick.end && pick.start < item.end)
    .map(item => item.id))
  if (ids.size === 0) {
    let start = pick.start, end = pick.end
    const spans = [...file.text.matchAll(/<!--\s*BL-(TEACH|EX|KP):BEGIN\s+([A-Z0-9-]+)\s*-->[\s\S]*?<!--\s*BL-\1:END\s+\2\s*-->/gu)]
      .filter(match => match.index <= start && end <= match.index + match[0].length)
      .sort((a, b) => a[0].length - b[0].length)
    if (spans[0] !== undefined) { start = spans[0].index; end = start + spans[0][0].length }
    const resolve = createCourseLinkResolver([...new Set([file.path, ...course.sources.map(item => item.path)])])
    for (const link of file.document.links) {
      if (link.start < start || link.start >= end) continue
      const relative = resolve(file.path, link.target, link.wiki).path
      const id = anchorId(link.anchor)
      if (course.sources.some(item => item.id === id && item.path === relative)) ids.add(id)
    }
  }
  if (ids.size === 0) throw new AssessmentError('ASSESSMENT_SCOPE_REQUIRED', '选区没有可核实的知识块链接，请从检测导图选择对应知识块')
  return course.sources.filter(source => ids.has(source.id)).map(source => ({ courseId, sourcePath: source.path,
    sourceVersion: course.version ?? '', chapterId: source.chapter, chapterTitle: source.chapterTitle, knowledgeId: source.id,
    knowledgeTitle: source.title, start: source.start, end: source.end, directory: source.directory }))
}

/** Admit closed-book assessments only for machine-confirmed delivery and canonical knowledge. */
export function assessmentAdmission(course: AssessmentCourse): {
  status: 'formal' | 'limited' | 'blocked'
  reasons: readonly string[]
} {
  const formal = course.delivery === 'accepted' && course.sources.some(item => item.canonical)
  return { status: course.delivery === 'blocked' ? 'blocked' : formal ? 'formal' : 'limited', reasons: course.reasons }
}

/** Attach explicitly mapped exercise passages for authoring. No unrelated chapter is offered to the model. */
export async function assessmentExercises(library: CourseLibrary, courseId: string, source: AssessmentSource): Promise<AssessmentSource['evidence']> {
  const overview = await library.overview(courseId)
  const files = overview.files.filter(item => !item.directory).map(item => item.path)
  const resolve = createCourseLinkResolver(files)
  const knowledge = await library.read(courseId, source.path)
  const chapter = assessmentChapters(knowledge).flatMap(item => item.knowledge).find(item => item.id === source.id)
  if (chapter === undefined) return []
  const result: { path: string; anchor: string; body: string }[] = []
  for (const link of knowledge.document.links) {
    if (link.start < chapter.start || link.start >= chapter.end || !/^EX-/u.test(anchorId(link.anchor))) continue
    const path = resolve(source.path, link.target, link.wiki).path
    if (path === undefined || !path.startsWith('学习文档/') || result.some(item => item.path === path && item.anchor === link.anchor)) continue
    try {
      const file = await library.read(courseId, path)
      const id = anchorId(link.anchor)
      const match = [...file.text.matchAll(/<!--\s*BL-EX:BEGIN\s+(EX-[A-Z0-9-]+)\s*-->[\s\S]*?<!--\s*BL-EX:END\s+\1\s*-->/gu)]
        .filter(item => item[1] === id)
      if (match.length !== 1 || !file.document.blocks.some(block => block.id === id)) continue
      result.push({ path, anchor: link.anchor, body: match[0]?.[0] ?? '' })
      if (result.length === 2) break
    } catch (error) {
      if (!(error instanceof CourseLibraryError) || (error.status !== 400 && error.status !== 404 && error.status !== 415)) throw error
    }
  }
  return result
}

export async function checkAssessmentEvidence(library: CourseLibrary, courseId: string, source: AssessmentSource): Promise<void> {
  for (const evidence of source.evidence) {
    const file = await library.read(courseId, evidence.path)
    if (!file.text.replaceAll('\r\n', '\n').includes(evidence.body.replaceAll('\r\n', '\n')))
      throw new AssessmentError('ASSESSMENT_SCOPE_STALE', '使用过的讲义练习已变化，请重新确认范围')
  }
}
