/** Course knowledge projection shared by the assessment tree and map. */
import { COURSE_ASSESSMENT_DIRECTORY } from './assessment-protocol.ts'
import type { CourseFile, CourseFileContent } from './index.ts'

interface KnowledgeRange {
  readonly id: string
  readonly title: string
  readonly start: number
  readonly end: number
}

export interface AssessmentKnowledge extends KnowledgeRange {
  readonly directory: string
}

export interface AssessmentChapter extends KnowledgeRange {
  readonly directory: string
  readonly knowledge: readonly AssessmentKnowledge[]
}

/** Selected course source and destination passed to the assessment entry point. */
export interface AssessmentTarget {
  readonly courseId: string
  readonly sourcePath: string
  readonly sourceVersion: string
  readonly chapterId: string
  readonly chapterTitle: string
  readonly knowledgeId: string
  readonly knowledgeTitle: string
  readonly start: number
  readonly end: number
  readonly directory: string
  readonly questionPath?: string
}

function semanticRanges(file: CourseFileContent) {
  const chapters: KnowledgeRange[] = []
  const knowledge: KnowledgeRange[] = []
  const open = new Map<string, number>()
  const code = file.document.nodes.filter(node => node.type === 'code')
  for (const match of file.text.matchAll(/^[ \t]*<!--\s*BL-(CHAPTER|K):(BEGIN|END)\s+([A-Z\d-]+)\s*-->[ \t]*\r?$/gmu)) {
    if (code.some(node => node.start <= match.index && match.index < node.end)) continue
    const id = match[3] ?? ''
    const key = `${match[1]}:${id}`
    if (match[2] === 'BEGIN') { open.set(key, match.index + match[0].length); continue }
    const start = open.get(key)
    open.delete(key)
    if (start === undefined) continue
    const heading = file.document.headings.find(item => item.start >= start && item.start < match.index)
    if (heading === undefined) continue
    const ranges = match[1] === 'CHAPTER' ? chapters : knowledge
    ranges.push({ id, title: heading.text, start: heading.start, end: match.index })
  }
  return { chapters: chapters.sort((a, b) => a.start - b.start), knowledge: knowledge.sort((a, b) => a.start - b.start) }
}

/** Read explicitly marked knowledge blocks, including those outside a chapter. */
export function markedCourseKnowledge(file: CourseFileContent): readonly KnowledgeRange[] {
  return semanticRanges(file).knowledge
}

function legacyRanges(file: CourseFileContent) {
  const headings = file.document.headings
  const code = file.document.nodes.filter(node => node.type === 'code')
  const anchors = [...file.text.matchAll(/^[ \t]*<a\s+id=["'](chapter-KC-[\d-]+|K-[\d-]+)["']\s*>\s*<\/a>[ \t]*\r?$/gimu)]
    .filter(match => !code.some(node => node.start <= match.index && match.index < node.end))
    .map(match => ({ id: match[1] ?? '', start: match.index, end: match.index + match[0].length }))
  const chapters: KnowledgeRange[] = []
  const knowledge: KnowledgeRange[] = []
  for (const [index, anchor] of anchors.entries()) {
    const chapter = anchor.id.toLowerCase().startsWith('chapter-')
    const next = anchors[index + 1]?.start ?? file.text.length
    const position = headings.findIndex(item => item.start >= anchor.end && item.start < next)
    const heading = headings[position]
    if (heading === undefined) continue
    const nextHeading = headings.slice(position + 1).find(item => item.depth <= heading.depth)?.start ?? file.text.length
    const end = chapter ? nextHeading : Math.min(next, nextHeading)
    const title = chapter ? heading.text.replace(/^章节知识\s*[:：]\s*/u, '') : heading.text
    const range = { id: anchor.id.replace(/^chapter-/iu, ''), title, start: heading.start, end }
    if (chapter) chapters.push(range)
    else knowledge.push(range)
  }
  return { chapters, knowledge }
}

function headingRanges(file: CourseFileContent): KnowledgeRange[] {
  const headings = file.document.headings.slice(file.document.headings[0]?.depth === 1 ? 1 : 0)
  const depth = Math.min(...headings.map(heading => heading.depth))
  return headings.flatMap((heading, index) => heading.depth === depth && !/^(?:章节索引|目录)$/u.test(heading.text) ? [{
    id: `chapter-${heading.start}`, title: heading.text, start: heading.start,
    end: headings.slice(index + 1).find(next => next.depth <= depth)?.start ?? file.text.length,
  }] : [])
}

function headingKnowledge(file: CourseFileContent, chapter: KnowledgeRange): KnowledgeRange[] {
  const headings = file.document.headings.filter(heading => heading.start > chapter.start && heading.start < chapter.end)
  const depth = Math.min(...headings.map(heading => heading.depth))
  return headings.flatMap((heading, index) => {
    if (heading.depth !== depth) return []
    const end = headings.slice(index + 1).find(next => next.depth <= depth)?.start ?? chapter.end
    const anchor = file.document.blocks.find(block => /^K-[\d-]+$/u.test(block.id) && block.start >= heading.end
      && block.start < (headings[index + 1]?.start ?? end))
    return [{ id: anchor?.id ?? `knowledge-${heading.start}`, title: heading.text, start: heading.start, end }]
  })
}

function folderName({ title, id }: KnowledgeRange, used: Set<string>): string {
  const clean = title.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/gu, ' ').trim().replace(/^\.+|[. ]+$/gu, '')
  const bounded = [...clean].slice(0, 80).join('').replace(/[. ]+$/gu, '')
  const base = bounded === '' || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(bounded) ? id : bounded
  let name = base
  for (let suffix = 1; used.has(name.toLowerCase()); suffix++) name = `${base} (${suffix + 1})`
  used.add(name.toLowerCase())
  return name
}

/** Find the canonical knowledge document in working, packaged and imported courses. */
export function assessmentSource(files: readonly CourseFile[]): string {
  const paths = files.filter(file => !file.directory).map(file => file.path)
  return ['知识内容.md', '课程文档/知识内容.md'].find(path => paths.includes(path))
    ?? paths.find(path => /(?:^|\/)知识内容\.(?:md|markdown)$/iu.test(path)
      && !path.startsWith('_工作区/') && !path.startsWith(`${COURSE_ASSESSMENT_DIRECTORY}/`)) ?? ''
}

/** Project chapter folders and knowledge blocks from the current course source. */
export function assessmentChapters(file: CourseFileContent): readonly AssessmentChapter[] {
  const canonical = semanticRanges(file)
  const legacy = canonical.chapters.length > 0 && canonical.knowledge.length > 0 ? undefined : legacyRanges(file)
  const structuredChapters = canonical.chapters.length > 0 ? canonical.chapters : legacy?.chapters ?? []
  const blocks = canonical.knowledge.length > 0 ? canonical.knowledge : legacy?.knowledge ?? []
  const chapters = structuredChapters.length > 0 ? structuredChapters : headingRanges(file)
  const usedChapters = new Set<string>()
  return chapters.map((chapter) => {
    const directory = `${COURSE_ASSESSMENT_DIRECTORY}/${folderName(chapter, usedChapters)}`
    const usedKnowledge = new Set<string>()
    const knowledge = structuredChapters.length === 0 && blocks.length === 0
      ? headingKnowledge(file, chapter)
      : blocks.filter(block => block.start > chapter.start && block.start < chapter.end)
    return { ...chapter, directory, knowledge: knowledge.map(block => ({
      ...block, directory: `${directory}/${folderName(block, usedKnowledge)}`,
    })) }
  })
}

/** Produce the same course-bound target for selection from any assessment surface. */
export function assessmentTarget(courseId: string, file: CourseFileContent, chapter: AssessmentChapter,
  block: AssessmentKnowledge, questionPath?: string): AssessmentTarget {
  return { courseId, sourcePath: file.path, sourceVersion: file.version, chapterId: chapter.id, chapterTitle: chapter.title,
    knowledgeId: block.id, knowledgeTitle: block.title, start: block.start, end: block.end, directory: block.directory,
    ...(questionPath === undefined ? {} : { questionPath }) }
}
