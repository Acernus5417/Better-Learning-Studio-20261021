import { createCourseLinkResolver, parseCourseDocument, type CourseFileContent, type CourseNode } from '@deepseek-ai/dsh-util-course-document'
import { courseAnchorOffset } from './chat-links.ts'
import type { CardEdge } from './core-card-layout.ts'

interface CardLink {
  readonly path: string
  readonly anchor: string
  readonly label: string
}

/** Optional review data recorded on the card. */
export interface CoreCardReview {
  readonly confidence?: string
  readonly assessmentFeedback?: string
}

export interface CoreCard {
  readonly review?: CoreCardReview
  readonly id: string
  readonly start: number
  readonly end: number
  readonly title: string
  readonly question: string
  readonly answer: string
  readonly lessons: readonly CardLink[]
}

export interface CoreCardDeck {
  readonly cards: readonly CoreCard[]
  readonly edges: readonly CardEdge[]
}

type Heading = CourseFileContent['document']['headings'][number]
type Field = 'question' | 'answer' | 'other'
interface Section {
  readonly id: string
  readonly start: number
  readonly end: number
  readonly heading: Heading
}

export function isCoreCardsFile(path: string): boolean {
  return /(?:^|[/\\])核心知识点\.(?:md|markdown)$/iu.test(path)
}

function field(name: string): Field | undefined {
  const key = name.trim().replace(/^[\d一二三四五六七八九十]+[.、)）]\s*/u, '').split(/[:：]/u, 1)[0] ?? ''
  if (/^(?:检索提示|检索任务|自测问题|思考题|核心问题|复习问题|问题|提问|正面|题目|Question|Prompt)$/iu.test(key))
    return 'question'
  if (/^(?:核对与纠错|答案与解析|参考答案|解答|答案|解析|背面|核对|反馈|结论|Answer|Solution)$/iu.test(key))
    return 'answer'
  if (/^(?:回补与应用入口|相关讲义|讲义链接|回补|掌握度快照|卡片信息|元数据)$/u.test(key)) return 'other'
  return undefined
}

function cardSections(file: CourseFileContent): Section[] {
  const { headings, nodes, blocks } = file.document
  const code = nodes.filter(node => node.type === 'code')
  const markers = [...file.text.matchAll(/^[ \t]*<!--\s*BL-KP:(BEGIN|END)\s+(KP-[\w-]+)\s*-->[ \t]*\r?$/gmu)]
    .filter(match => !code.some(node => node.start <= match.index && match.index < node.end))
  const explicit: Section[] = []
  let opened: RegExpExecArray | undefined
  for (const marker of markers) {
    if (marker[1] === 'BEGIN') { opened = marker; continue }
    const id = opened?.[2]
    if (opened === undefined || id === undefined || id !== marker[2]) continue
    const heading = headings.find(item => opened !== undefined && item.start > opened.index && item.start < marker.index)
    if (heading !== undefined) explicit.push({ id, heading, start: heading.start, end: marker.index })
    opened = undefined
  }
  // Older exports use heading sections and optional Obsidian block IDs.
  if (explicit.length > 0) return explicit
  const counts = new Map<string, number>()
  const identities = new Map(headings.map((heading) => {
    const occurrence = (counts.get(heading.text) ?? 0) + 1
    counts.set(heading.text, occurrence)
    return [heading.start, JSON.stringify([heading.text, occurrence])]
  }))
  const legacy = headings.flatMap((heading, index) => {
    if (heading.depth < 2 || field(heading.text) !== undefined || /目录|^索引$/u.test(heading.text)) return []
    const end = headings.slice(index + 1).find(item => item.depth <= heading.depth)?.start ?? file.text.length
    const beforeChild = headings[index + 1]?.start ?? end
    const anchors = blocks.filter(block => block.start >= heading.end && block.start < Math.min(end, beforeChild))
    const id = anchors.find(block => block.id.startsWith('KP-'))?.id
    const hasFields = headings.some(item => item.depth === heading.depth + 1 && item.start > heading.start
      && item.start < end && (field(item.text) === 'question' || field(item.text) === 'answer'))
    if (id === undefined && !hasFields && !/^[ \t]*(?:\*\*)?(?:问题|题目|答案|解答)(?:\*\*)?[:：]/mu.test(
      file.text.slice(heading.end, Math.min(end, beforeChild)),
    )) return []
    return [{ id: id ?? identities.get(heading.start) ?? String(heading.start), heading, start: heading.start, end }]
  })
  if (legacy.length > 0) return legacy
  const titles = headings.filter(heading => heading.depth >= 2 && field(heading.text) === undefined && !/目录|^索引$/u.test(heading.text))
  const depth = Math.min(...titles.map(heading => heading.depth))
  return titles.filter(heading => heading.depth === depth).map(heading => ({
    id: identities.get(heading.start) ?? String(heading.start), heading, start: heading.start,
    end: headings.find(item => item.start > heading.start && item.depth <= heading.depth)?.start ?? file.text.length,
  }))
}

function wikiNodes(nodes: readonly CourseNode[]): CourseNode[] {
  return nodes.flatMap(node => node.type === 'wiki' ? [node] : wikiNodes(node.children ?? []))
}

function faceText(file: CourseFileContent, section: Section, wikis: readonly CourseNode[]) {
  const headings = file.document.headings.filter(item => item.start > section.heading.start && item.start < section.end
    && item.depth === section.heading.depth + 1)
  const read = (start: number, end: number): string => {
    let cursor = start
    let content = ''
    for (const wiki of wikis) {
      if (wiki.start < start || wiki.end > end || wiki.start < cursor) continue
      content += file.text.slice(cursor, wiki.start) + (wiki.value ?? wiki.url ?? '')
      cursor = wiki.end
    }
    return (content + file.text.slice(cursor, end)).replace(/^\s*(?:KP-[\w-]+\s+)?\^KP-[\w-]+\s*$/gmu, '')
      .replace(/<!--\s*BL-REL:BEGIN[\s\S]*?<!--\s*BL-REL:END[^>]*-->/gu, '')
      .replace(/^[ \t]*<!-- studio-card-(?:link|unlink): [^\s]+ -->[ \t]*$/gmu, '').trim()
  }
  const values = { question: [] as string[], answer: [] as string[] }
  let confidence: string | undefined
  for (const [index, heading] of headings.entries()) {
    const key = field(heading.text)
    const end = headings[index + 1]?.start ?? section.end
    if (key === 'question' || key === 'answer') values[key].push(read(heading.end, end))
    if (/掌握度(?:快照)?$/u.test(heading.text)) {
      const snapshot = read(heading.end, end).replaceAll('**', '')
      confidence = /(?:^|[\s；;。])置信度\s*[:：]\s*([^；;。\r\n]+)/u.exec(snapshot)?.[1]?.trim() || confidence
    }
  }
  const first = read(section.heading.end, headings[0]?.start ?? section.end)
  const row = /^\|\s*(掌握度\s*[/／]\s*)?置信度\s*\|([^\r\n|]+)\|/mu.exec(first)
  const tableConfidence = row?.[2]
  if (confidence === undefined && tableConfidence !== undefined) {
    confidence = (row?.[1] === undefined ? tableConfidence : tableConfidence.split(/\s*[/／]\s*/u).at(-1))?.trim() || undefined
  }
  const inline = [...first.matchAll(/^[ \t]*(?:\*\*)?(问题|题目|答案|解答)(?:\*\*)?[:：](?:\*\*)?[ \t]*/gmu)]
  for (const [index, match] of inline.entries()) {
    const key = field(match[1] ?? '')
    if (key === 'question' || key === 'answer') values[key].push(first.slice(match.index + match[0].length, inline[index + 1]?.index))
  }
  return {
    ...(confidence === undefined ? {} : { review: { confidence } }),
    question: values.question.join('\n\n').trim(),
    answer: values.answer.join('\n\n').trim() || (inline.length === 0 && values.question.length === 0
      ? read(section.heading.end, section.end) : ''),
  }
}

function cardLinkMarkers(file: CourseFileContent, section: Section) {
  const fragment = file.text.slice(section.start, section.end)
  const markers = fragment.matchAll(/^[ \t]*<!-- studio-card-(link|unlink): ([^\s]+) -->[ \t]*(?:\r?\n|$)/gmu)
  return [...markers].flatMap((match) => {
    const start = section.start + match.index
    if (file.document.nodes.some(node => node.type === 'code' && node.start <= start && start < node.end)) return []
    try {
      return [{ from: section.id, to: decodeURIComponent(match[2] ?? ''), unlinked: match[1] === 'unlink',
        start, end: start + match[0].length }]
    } catch {
      return []
    }
  })
}

/** Read canonical KP boundaries and older heading-based cards from the source document. */
export function parseCoreCards(file: CourseFileContent, paths: readonly string[] = []): CoreCardDeck {
  const sections = cardSections(file)
  const byId = new Map(sections.map(section => [section.id, section]))
  const wikis = wikiNodes(file.document.nodes)
  const wikiLabels = new Map(wikis.map(wiki => [wiki.url, wiki.value]))
  const resolve = createCourseLinkResolver(paths.includes(file.path) ? paths : [...paths, file.path])
  const edges: CardEdge[] = []
  const pairs = new Set<string>()
  const markers = new Map(sections.map(section => [section.id, cardLinkMarkers(file, section)]))
  const suppressed = new Set([...markers.values()].flat().filter(marker => marker.unlinked).map(edgeKey))
  function addEdge(from: string, to: string): void {
    const pair = edgeKey({ from, to })
    if (from === to || !byId.has(to) || pairs.has(pair) || suppressed.has(pair)) return
    pairs.add(pair)
    edges.push({ from, to })
  }
  const cards = sections.map((section) => {
    const lessons = new Map<string, CardLink>()
    const links = file.document.links.filter(link => link.start >= section.start && link.start < section.end && !link.embed)
    for (const link of links) {
      const { path } = resolve(file.path, link.target, link.wiki)
      if (path === file.path && link.anchor) {
        const offset = courseAnchorOffset(file.document, link.anchor)
        const target = (link.anchor.startsWith('^') ? byId.get(link.anchor.slice(1)) : undefined)
          ?? sections.find(item => offset !== undefined && item.start <= offset && offset < item.end)
        if (target !== undefined) addEdge(section.id, target.id)
      } else if (path !== undefined && path !== file.path && /\.(?:md|markdown)$/iu.test(path)
        && (/(?:^|\/)(?:学习文档|讲义)\//u.test(path) || /^\^L-/u.test(link.anchor))) {
        const key = path + '#' + link.anchor
        lessons.set(key, {
          path, anchor: link.anchor,
          label: wikiLabels.get(link.target + (link.anchor ? '#' + link.anchor : '')) || (path.split('/').at(-1) ?? path).replace(/\.(?:md|markdown)$/iu, ''),
        })
      }
    }
    for (const marker of markers.get(section.id) ?? []) if (!marker.unlinked) addEdge(marker.from, marker.to)
    return { id: section.id, start: section.start, end: section.end, title: section.heading.text,
      ...faceText(file, section, wikis), lessons: [...lessons.values()] }
  })
  return { cards, edges }
}

export function edgeKey({ from, to }: CardEdge): string { return JSON.stringify([from, to].sort()) }

/** Edit a canvas link while preserving ordinary and generator-owned Markdown links. */
export function editCoreCardLink(file: CourseFileContent, edge: CardEdge, linked: boolean): string | undefined {
  const sections = cardSections(file)
  if (edge.from === edge.to || !sections.some(section => section.id === edge.from) || !sections.some(section => section.id === edge.to))
    return undefined
  const key = edgeKey(edge)
  const hasEdge = (document: CourseFileContent) => parseCoreCards(document).edges.some(item => edgeKey(item) === key)
  if (hasEdge(file) === linked) return file.text
  let text = file.text
  const fromBothCards = sections.filter(section => section.id === edge.from || section.id === edge.to)
  const markers = fromBothCards.flatMap(section => cardLinkMarkers(file, section)).filter(marker => edgeKey(marker) === key)
  for (const marker of markers.sort((a, b) => b.start - a.start)) text = text.slice(0, marker.start) + text.slice(marker.end)
  const document = text === file.text ? file : { ...file, text, document: parseCourseDocument(text) }
  if (hasEdge(document) === linked) return text
  const source = cardSections(document).find(card => card.id === edge.from)
  if (source === undefined) return undefined
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const target = encodeURIComponent(edge.to).replaceAll('-', '%2D')
  const directive = linked ? 'link' : 'unlink'
  return text.slice(0, source.end) + newline + `<!-- studio-card-${directive}: ${target} -->`
    + newline + newline + text.slice(source.end)
}
