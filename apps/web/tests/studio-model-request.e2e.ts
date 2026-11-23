/** Shipped Studio presets must render their persona before requesting a model. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { AssessmentCommand, AssessmentCommandResult, AssessmentView } from '@deepseek-ai/dsh-util-course-document'
import { createUserMessage, LlmAdapter, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, LlmModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { join } from 'node:path'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { installCourseWorkflowApi } from '../../desktop-host/src/course-workflow-api.ts'
import { installCourseLibraryApi } from '../../desktop-host/src/course-library-api.ts'
import { launchWebScaffold, type WebScaffold } from './scaffold.ts'
import { chromium } from 'playwright'
import { newEnglishPage, ZH_BROWSER_LOCALE } from './support.ts'
import { CoursePresentationService } from '../../desktop-host/src/course-presentation.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'

const toolkit = new URL('../../desktop/resources/skills/study-explain/visual-toolkit/parameter-demo.html', import.meta.url)
const explainInstructions = '## 设计对话内演示'
const geometrySource = 'https://geometry.example/triangle-area'
const geometryQuery = 'triangle area formula base perpendicular height application'
const algorithmQuery = 'binary search sorted input practical use and complexity'
const algorithmSource = 'https://algorithms.example/binary-search'
const geometryUsage = 'Base × perpendicular height → divide by two.'

const avlQuestion = 'AVL 树以 30 为根，右孩子是 40，40 的左孩子是 35、右孩子是 50。左旋时为什么 35 要换到 30 右侧？请演示。'
const avlLabels = ['旋转前 · 30 是根', '换接预览 · 35 将转到 30 右侧', '旋转后 · 40 是根'] as const

const exampleInstructions = '<skill_content name="study-example">'
const exampleLesson = '学习文档/01-课堂概念.md'

function exampleFrame(label: string, visual: string) {
  return { label, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160" viewBox="0 0 320 160">
    <rect width="320" height="160" fill="white"/>${visual}</svg>` }
}

const exampleDemos = [
  {
    mode: 'static', course: '三角形 · 具象化回归',
    passage: '三角形由三条线段首尾相接围成，三个顶点不能共线。',
    goal: '三角形的三个顶点不能共线。',
    example: '把顶点向底边压低，只要它还在底边之外，三条边仍围成三角形。',
    display: { id: 'triangle-condition', title: '三角形判据', frames: [exampleFrame('三个顶点不共线',
      '<path d="M50 110L260 110L130 45Z" fill="#dbeafe" stroke="#1e40af" stroke-width="3"/>')] },
  },
  {
    mode: 'animation', course: '铜球受热 · 具象化回归',
    passage: '铜球受热时直径增大。铜球能穿过铁环的条件是直径小于环口内径。',
    goal: '铜球直径超过环口内径后会被卡住。',
    example: '假设铁环的内径固定，原来略小于环口的铜球受热后会变大。冷却时它缩回原来的大小。',
    display: { id: 'heated-ball', title: '铜球受热与冷却', frames: [exampleFrame('铜球直径先增大再缩小',
      '<circle cx="160" cy="80" r="42" fill="none" stroke="#172554" stroke-width="3" stroke-dasharray="5 3"/><circle cx="160" cy="80" r="31" fill="#60a5fa"><animate attributeName="r" values="31;53;31" begin="0s" dur="4s" repeatCount="indefinite"/></circle>')] },
  },
  {
    mode: 'steps', course: '二分查找 · 具象化回归',
    passage: '二分查找每次根据中点缩小候选区间。',
    context: '只在升序数组内查找。中点向下取整；中点小于目标时，从中点后一位继续查找。',
    goal: '二分查找用中点排除一半候选项。',
    example: '在有序整数 1 到 8 中找 8，先检查 4。因为 4 小于 8，下一轮只看 5 到 8。',
    display: { id: 'binary-search', title: '二分查找缩小区间', controls: 'steps', frames: [
      exampleFrame('比较 4，候选区间 1 到 8', '<rect x="32" y="66" width="256" height="32" fill="#93c5fd"/><line x1="144" x2="144" y1="54" y2="110" stroke="#1e40af" stroke-width="3"/>'),
      exampleFrame('排除 1 到 4，只剩 5 到 8', '<rect x="32" y="66" width="128" height="32" fill="#e2e8f0"/><rect x="160" y="66" width="128" height="32" fill="#60a5fa"/>'),
    ] },
  },
] as const

function avlDisplay() {
  type NodePosition = { id: number; parent: number | null; x: number; y: number }
  const before: NodePosition[] = [
    { id: 30, parent: null, x: 85, y: 38 },
    { id: 40, parent: 30, x: 222, y: 91 },
    { id: 35, parent: 40, x: 165, y: 151 },
    { id: 50, parent: 40, x: 283, y: 151 },
  ]
  const after: NodePosition[] = [
    { id: 40, parent: null, x: 185, y: 38 },
    { id: 30, parent: 40, x: 93, y: 98 },
    { id: 35, parent: 30, x: 132, y: 159 },
    { id: 50, parent: 40, x: 283, y: 98 },
  ]
  const frames = [before, before, after].map((nodes, index) => {
    const preview = index === 1
    const edges = nodes.flatMap((node) => {
      if (node.parent === null) return []
      const parent = nodes.find(item => item.id === node.parent)!
      return [`<line id="edge-${parent.id}-${node.id}" x1="${parent.x}" y1="${parent.y}" x2="${node.x}" y2="${node.y}"/>`]
    }).join('')
    const objects = nodes.map(({ id, x, y }) => `<g id="node-${id}" transform="translate(${x} ${y})">
      <circle r="18" fill="${preview && id === 35 ? '#f59e0b' : '#dbeafe'}" stroke="#1e3a8a"/>
      <text y="5" text-anchor="middle" fill="#172554" font-size="14">${id}</text>
    </g>`).join('')
    const label = avlLabels[index]!
    const transfer = preview ? '<path d="M149 158 Q91 163 91 57" fill="none" stroke="#b45309" stroke-width="2" stroke-dasharray="4 3" marker-end="url(#transfer-arrow)"/>' : ''
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220" width="360" height="220">
      <title>${label}</title>
      <defs><marker id="transfer-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3L0 6Z" fill="#b45309"/></marker></defs>
      <rect width="360" height="220" fill="white"/>
      <g id="connection-layer" stroke="#334155" stroke-width="2">${edges}</g>
      <g id="object-layer">${objects}</g>
      <g id="annotation-layer"><text x="180" y="204" text-anchor="middle" font-size="14">${label}</text></g>
      <g id="interaction-layer">${transfer}</g>
    </svg>`
    return { svg, label }
  })
  return { id: 'avl-rotation', title: 'AVL 左旋', frames, controls: 'steps' }
}

const assessmentQuestions = ['（1，2）加（3，4）后横分量？', '同向的（1，0）与（2，0）相加得到？',
  '（-1，2）加（3，5）后横分量？', '向量（0，1）加（0，2）的纵分量？']
const assessmentAnswers = ['4', '3', '2', '3']
const assessmentChoice = '向量相加应当怎样匹配坐标？'
const assessmentShort = '用坐标表示说明，为什么两个不同坐标轴上的分量不能交叉相加？'
const feynmanPrompt = '请向初学者解释什么是线性无关，避免直接背定义。'
const feynmanFollowup = '请举一对非零但线性相关的向量，解释为什么它们是反例。'
const candidateMeta = { title: '向量', rationale: '检查向量基础', requiresReason: false, transfer: false }

const browserAssessmentPlan = { method: 'objective', goal: '计算向量和的指定分量', counterexample: '把不同方向上的分量交叉相加',
  disproof: '只把同一坐标轴的两个分量相加', observations: ['对应分量能够独立求和'], references: ['K-000001'],
  prerequisite: 'satisfied', requiredQuestions: ['旧格式题量回归'] } as const

function assessmentFixtureReply(text: string): string | undefined {
  if (text.includes('依据一个知识块编写') && text.includes('对应坐标分量分别相加')) {
    const recheck = text.includes('"priorPrompts":["')
    if (recheck && !text.includes('重试整套出题')) return JSON.stringify({ plan: browserAssessmentPlan, questions: [] })
    const numeric = assessmentQuestions.map((prompt, index) => ({
      ...candidateMeta, prompt, options: [], rule: { kind: 'number', expected: assessmentAnswers[index], tolerance: '0', toleranceKind: 'absolute' },
      representation: index < 2 ? '坐标' : '方向分量', family: `复核样本-${index}`, source: 'K-000001',
    }))
    const choice = { ...candidateMeta, prompt: assessmentChoice, options: [{ id: 'A', label: '同轴对应' }, { id: 'B', label: '交叉坐标' }],
      rule: { kind: 'choice', correct: 'A' }, representation: '坐标', family: '运算条件', source: 'K-000001' }
    const short = { ...candidateMeta, prompt: assessmentShort, options: [], rule: { kind: 'open', points: ['基向量分别对应坐标轴'] },
      representation: '理由说明', family: '坐标系', source: 'K-000001' }
    return JSON.stringify({ knowledgeId: 'K-000001', body: '对应坐标分量分别相加', priorPrompts: [], exercises: [],
      plan: { ...browserAssessmentPlan, method: 'structured', counterexample: null }, questions: recheck ? numeric.slice(2) : [...numeric.slice(0, 2), choice, { title: '缺字段' }, short, choice] })
  }
  if (text.includes('依据一个知识块编写') && text.includes('只有全零系数才能使线性组合为零')) {
    return JSON.stringify({ plan: { ...browserAssessmentPlan, method: 'dialogue', goal: '解释线性无关的含义', references: ['K-000002'] },
      questions: [{ ...candidateMeta, prompt: feynmanPrompt, options: [], source: 'K-000002', family: '概念边界', representation: '例子',
        rule: { kind: 'open', points: ['能说明每个向量的独立贡献'], followup: feynmanFollowup } }] })
  }
  if (text.includes('独立求解以下题目')) {
    if (text.includes(assessmentChoice)) return JSON.stringify({ answer: 'A', explanation: '只把匹配同一坐标轴的分量相加。' })
    const index = assessmentQuestions.findIndex(question => text.includes(question))
    if (index >= 0) return JSON.stringify({ answer: assessmentAnswers[index], explanation: '按题目指定的坐标分量相加。' })
  }
  if (text.includes('只按给定知识块和题面') && text.includes('对应坐标分量分别相加'))
    return JSON.stringify({ aligned: true, explanation: '题目只需要同一坐标轴的加法。' })
  return undefined
}

class StudioRequestAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  release: (() => void) | undefined
  citationReply: string | undefined
  tutorGates: { reasoning: Promise<void>; reply: Promise<void> } | undefined
  semanticFixture = false

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(['studio-model', 'studio-review-model'].map(id => ({ provider, id, name: id })))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const assessment = options.messages.filter(message => message.role === 'user')
      .flatMap(message => message.content).flatMap(block => block.type === 'text' ? [block.text] : [])
      .map(assessmentFixtureReply).findLast(value => value !== undefined)
    if (assessment !== undefined) {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: assessment }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: assessment } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (this.tutorGates !== undefined && options.messages.some(message => message.role === 'user'
      && message.content.some(block => block.type === 'text' && block.text === 'Tutor breathing regression'))) {
      const gates = this.tutorGates
      const reasoning = 'Tutor private reasoning fixture.'
      const first = 'First streamed sentence.'
      const last = ' The answer is complete.'
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: reasoning }
      await gates.reasoning
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } }
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: first }
      await gates.reply
      yield { type: 'text-delta', index: 1, text: last }
      yield { type: 'block-end', index: 1, block: { type: 'text', text: first + last } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const keypoints = options.messages.findLastIndex(message => message.role === 'user'
      && message.content.some(block => block.type === 'text' && block.text.includes('<skill_content name="study-summarize">')))
    if (keypoints >= 0 && !options.messages.slice(keypoints + 1).some(message => message.role === 'assistant'
      && message.content.some(block => block.type === 'text' && block.text.includes('### Key points in brief')))) {
      const input = options.messages[keypoints]!.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
      expect(input).toContain('数学与统计')
      expect(input).toContain('计算机与编程')
      expect(input).toContain('直接输出 Markdown 正文')
      expect(input).toContain('## 速览版式')
      expect(input).toContain('概念、结论和用法')
      expect(input).toContain('原理、机制、证明、推导、来历和实现细节留给学习者另行追问')
      const programming = input.includes('Binary search needs sorted input.')
      expect(input).toContain(programming ? 'Binary search' : 'Area is half the product of base and perpendicular height.')
      expect(input).not.toContain('OTHER TOPIC OUTSIDE THE KNOWLEDGE BLOCK')
      const results = options.messages.slice(keypoints + 1).filter(message => message.role === 'tool')
      if (results.length === 0) {
        const id = ToolCallId('studio-keypoints-search'), name = 'web_search'
        const args = JSON.stringify({ queries: [programming ? algorithmQuery : geometryQuery] })
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const url = programming ? algorithmSource : geometrySource
      const found = results.some(message => message.content.some(block => block.type === 'text' && block.text.includes(url)))
      const points = programming
        ? [
          '- **Concept** — Binary search locates a target in a sorted list.',
          '- **Result** — It takes O(log n) comparisons.',
          [
            '| Situation | How to use |',
            '| --- | --- |',
            '| Sorted list | Binary search needs sorted input. Pass the sorted list and target to get the matching index. |',
            '| Unsorted list | Sort the list first or use linear search. |',
          ].join('\n'),
        ]
        : [
          '- **Concept** — The height of a triangle is perpendicular to its chosen base.',
          '- **Area formula** — Area is half the product of base and perpendicular height.',
          '---',
          '- **How to use** — ' + geometryUsage,
        ]
      const links = found
        ? [programming ? '[Read the binary search source](' + url + ')' : '[Read the geometry source](' + url + ')']
        : ['The search returned no usable references.']
      const text = ['### Key points in brief', ...points, ...links].join('\n\n')
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const lastUser = options.messages.findLastIndex(message => message.role === 'user'
      && message.content.some(block => block.type === 'text' && (block.text.includes(explainInstructions) || block.text.includes(avlQuestion) || block.text.includes(exampleInstructions))))
    const userText = options.messages[lastUser]?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') ?? ''
    const results = options.messages.slice(lastUser + 1).filter(message => message.role === 'tool')
    const isAvlDemo = userText.includes(avlQuestion)
    const example = userText.includes(exampleInstructions) ? exampleDemos.find(demo => userText.includes(`\n${demo.passage}\n</course-quote:`)) : undefined
    if (example !== undefined) {
      const readContext = 'context' in example
      if (results.length < (readContext ? 2 : 1)) {
        const lookup = readContext && results.length === 0
        const name = lookup ? 'course_read' : 'study_show'
        const id = ToolCallId(`studio-example-${results.length}`)
        const args = JSON.stringify(lookup ? { path: exampleLesson } : example.display)
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const fence = '```'
      const text = `${example.goal}\n\n${example.example}\n\n${fence}study-visual\n${example.display.id}\n${fence}`
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if ((isAvlDemo || userText.includes(explainInstructions)) && results.length < (isAvlDemo ? 4 : 3)) {
      const id = ToolCallId('studio-study-' + results.length)
      const name = results.length < 2 ? 'study_skill' : 'study_show'
      const args = JSON.stringify(results.length === 0 ? {} : results.length === 1 ? { name: 'study-explain' } : isAvlDemo ? (results.length === 2 ? avlDisplay()
        : { id: 'slope', title: 'Slope demo', html: (await readFile(toolkit, 'utf8'))
          .replace('</style>', 'main { min-width: 740px; margin: 24px 0; } svg { height: 520px; }</style>') }) : { id: 'source-positions', title: 'Source positions', controls: 'playback', intervalMs: 1000, frames: [
        { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="red"/></svg>', label: 'First visual' },
        { path: '附件/example-frame.png', label: 'Second visual' },
        { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><circle cx="12" cy="12" r="9"/></svg>', label: 'Third visual' },
      ] })
      const prose = isAvlDemo && results.length >= 2
        ? results.length === 2 ? '35 大于 30、小于 40，所以它转到 30 的右侧。' : 'Compare that discrete change to a continuous slope.'
        : undefined
      const index = prose === undefined ? 0 : 1
      if (prose !== undefined) {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: prose } }
      }
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id, name, argumentsDelta: args }
      yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const longReasoning = JSON.stringify(options.messages).includes('Composer expansion regression')
    if (longReasoning) {
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'reasoning', text: 'A long reasoning paragraph for layout measurement.\n\n'.repeat(80) },
      }
    }
    const textIndex = longReasoning ? 1 : 0
    let semanticReply: string | undefined
    if (this.semanticFixture) {
      const prompt = options.messages
        .filter(message => message.role === 'user')
        .flatMap(message => message.content)
        .flatMap(block => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      const review = prompt.includes('任务：独立审核')
      const match = review ? /原文：(\{[\s\S]*?\})\n待审计划：/u.exec(prompt) : /资料：(\{[\s\S]*\})/u.exec(prompt)
      if (match !== null) {
        const data = JSON.parse(match[1]!) as { units: string[] }
        semanticReply = JSON.stringify(
          review
            ? {
              approved: [],
              units: data.units.map(unit => ({ unit, passed: true, reason: '原文内容明确，普通排版足够清楚' })),
              missing: [],
            }
            : { annotations: [], units: data.units.map(unit => ({ unit, reason: '没有需要额外强调的内容' })) },
        )
      }
    }
    yield { type: 'block-start', index: textIndex, blockType: 'text' }
    yield {
      type: 'block-end',
      index: textIndex,
      block: {
        type: 'text',
        text:
          semanticReply ??
          (isAvlDemo ? 'Both demonstrations finish in the reply.' : undefined) ??
          (JSON.stringify(options.messages).includes('Course citation regression')
            ? (this.citationReply ?? 'No citation fixture')
            : userText.includes(explainInstructions) ? 'Studio model request accepted.\n\n```study-visual\nsource-positions\n```'
              : 'Studio model request accepted.'),
      },
    }
    if (longReasoning)
      await new Promise<void>((resolve) => {
        this.release = resolve
      })
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('web e2e: Studio model request', { retry: 0 }, () => {
  let scaffold: WebScaffold
  let library: Awaited<ReturnType<typeof installCourseLibraryApi>>
  let studyRoot: string
  const adapter = new StudioRequestAdapter()
  const geometrySearches: string[] = []
  let geometrySearchFails = false

  beforeAll(async () => {
    studyRoot = await mkdtemp(join(tmpdir(), 'bls-study-skills-e2e-'))
    vi.stubEnv('BLS_COURSE_ROOT', join(studyRoot, 'course'))
    const resources = join(studyRoot, 'studio-resources', 'skills')
    vi.stubEnv('BLS_STUDY_SKILLS_ROOT', resources)
    for (const name of ['study-explain', 'study-example', 'study-summarize']) {
      const directory = join(resources, name)
      await mkdir(directory, { recursive: true })
      await copyFile(new URL(`../../desktop/resources/skills/${name}/SKILL.md`, import.meta.url), join(directory, 'SKILL.md'))
    }
    const oldSkill = join(studyRoot, 'skills', 'study-quiz')
    await mkdir(oldSkill, { recursive: true })
    await writeFile(join(oldSkill, 'SKILL.md'), '---\nname: study-quiz\ndescription: Legacy Documents skill\n---\nLegacy quiz instructions\n')
    const searchOverlay = join(studyRoot, 'keypoints-search.yml')
    await writeFile(searchOverlay, '- id: web\n  config:\n    searchProvider: studio-keypoints-test\n')
    scaffold = await launchWebScaffold({ extraOverlayPath: searchOverlay })
    scaffold.ctx.effect(() => scaffold.ctx.web.registerSearchProvider({
      id: 'studio-keypoints-test', available: () => true,
      async search({ query }) {
        geometrySearches.push(query)
        if (geometrySearchFails) throw new Error('Search is temporarily unavailable')
        const sources = query === algorithmQuery ? [{ url: algorithmSource, title: 'Algorithms reference', snippet: 'Requires sorted input.' }]
          : [{ url: geometrySource, title: 'Geometry reference', snippet: geometryUsage }]
        return { sources, truncated: false }
      },
    }))
    await installCourseWorkflowApi(
      scaffold.ctx,
      join(scaffold.harnessHome, 'runtime-source'),
      join(scaffold.harnessHome, 'runtime-install'),
      fileURLToPath(new URL('../../desktop/resources/workflows/better-learning/scripts', import.meta.url)),
      { intervalMs: 90_000, silentMs: 900_000 },
    )
    scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter(['studio-prompt-test'], adapter))
    library = await installCourseLibraryApi(scaffold.ctx, join(studyRoot, 'course'))
  }, 120_000)

  afterAll(async () => {
    try { await scaffold?.close() }
    finally {
      vi.unstubAllEnvs()
      if (studyRoot !== undefined) await rm(studyRoot, { recursive: true, force: true })
    }
  })

  it.each([
    'better-learning',
    'better-learning-vision',
    'better-learning-probe',
    'better-learning-study',
    'better-learning-presentation',
  ])('sends a model request and saves its answer under %s', async (preset) => {
    const before = adapter.requests.length
    const handle = await scaffold.ctx.agents.create({
      sessionId: SessionId(`studio-prompt-${preset}`),
      meta: { cwd: scaffold.workspaceCwd, agentPreset: preset },
      agentOptions: { provider: 'studio-prompt-test', model: 'studio-model' },
      setup: agentCtx => scaffold.ctx.agentPresets.mount(agentCtx, preset).then(() => undefined),
    })
    try {
      const tools = scaffold.ctx.tools
        .schemas(handle.agent)
        .map(tool => tool.name)
        .sort()
      if (preset === 'better-learning-vision') expect(tools).toEqual(['edit', 'read', 'read_image', 'write'])
      else if (preset === 'better-learning-probe') expect(tools).toEqual(['read_image', 'write'])
      else if (preset === 'better-learning-study') expect(tools).toEqual(['course_read', 'study_show', 'study_skill', 'web_fetch', 'web_search'])
      else if (preset === 'better-learning-presentation') expect(tools).toEqual([])
      else expect(tools).toEqual(expect.arrayContaining(['course_workflow', 'read', 'write', 'edit']))
      handle.agent.followup(
        createUserMessage({
          content: [{ type: 'text', text: 'Reply briefly without using tools.' }],
          source: { kind: 'user' },
        }),
      )
      await handle.agent.whenIdle()
      const requests = adapter.requests.slice(before)
      expect(requests).toHaveLength(1)
      const request = requests[0]!
      const system = request.messages
        .filter(message => message.role === 'system')
        .flatMap(message => message.content)
        .flatMap(block => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      const user = request.messages
        .filter(message => message.role === 'user')
        .flatMap(message => message.content)
        .flatMap(block => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      expect(system).not.toContain('{{cwd}}')
      expect(user).toContain(`Current working directory: ${JSON.stringify(scaffold.workspaceCwd)}.`)
      if (preset === 'better-learning') expect(system).toContain('当前模型是 studio-model。')
      const events = handle.agent.session.snapshotEvents()
      expect(
        events.some(
          event =>
            event.type === 'assistant/message' && JSON.stringify(event.data).includes('Studio model request accepted.'),
        ),
      ).toBe(true)
      expect(
        events
          .filter(event => event.type === 'system/message')
          .some(event => JSON.stringify(event.data).includes('{{cwd}}')),
      ).toBe(false)
      expect({
        preset,
        tools,
        eventTypes: events.map(event => event.type),
        answer: 'Studio model request accepted.',
      }).toMatchSnapshot()
    } finally {
      await handle.dispose()
    }
  })

  it('logs independent tool-less presentation requests before content publication', async () => {
    const children: Agent[] = []
    const off = scaffold.ctx.on('agent/created', ({ agent }) => {
      if (agent.session.header.agentPreset === 'better-learning-presentation') children.push(agent)
    })
    const handle = await scaffold.ctx.agents.create({
      sessionId: SessionId('semantic-presentation-parent'),
      meta: { cwd: scaffold.workspaceCwd, agentPreset: 'better-learning' },
      agentOptions: { provider: 'studio-prompt-test', model: 'studio-model' },
      setup: agentCtx => scaffold.ctx.agentPresets.mount(agentCtx, 'better-learning').then(() => undefined),
    })
    const course = join(scaffold.harnessHome, 'presentation-course')
    await mkdir(course)
    adapter.semanticFixture = true
    try {
      const source = '# 定义\n\n函数的输出是唯一的。\n'
      const before = adapter.requests.length
      const service = new CoursePresentationService(scaffold.ctx)
      const result = await service.publish(
        course,
        { kind: 'lesson', path: '讲义.md', text: source },
        handle.agent,
        new AbortController().signal,
        async () => {
          expect(adapter.requests.length - before).toBe(2)
          await writeFile(join(course, '讲义.md'), source)
          return { state: 'done', failure_kind: null }
        },
      )
      expect(children).toHaveLength(2)
      expect(result.presentation).toMatchObject({ passed: 1, basic: 0, annotations: 0 })
      const requests = adapter.requests.slice(before)
      expect(requests.every(request => (request.tools ?? []).length === 0)).toBe(true)
      const logged = children.map(agent => agent.session.snapshotEvents())
      expect(
        logged.every(events =>
          events.some(
            event => event.type === 'user/message' && JSON.stringify(event.data).includes('函数的输出是唯一的。'),
          ),
        ),
      ).toBe(true)
      expect({
        toolCounts: requests.map(request => request.tools?.length ?? 0),
        childPresets: children.map(agent => agent.session.header.agentPreset),
        promptsLogged: logged.map(events =>
          events
            .filter(event => event.type === 'user/message')
            .some(event => JSON.stringify(event.data).includes('函数的输出是唯一的。')),
        ),
        content: await readFile(join(course, '讲义.md'), 'utf8'),
      }).toMatchSnapshot()
    } finally {
      adapter.semanticFixture = false
      off()
      await handle.dispose()
    }
  }, 120_000)

  it('renders a course graph with orphan files off and a fixed settings entry', async () => {
    const course = await library.create('Graph reading course')
    for (const path of ['学习文档/01-A.md', '学习文档/02-B.md', '学习文档/03-Orphan.md'])
      await library.createFile(course.id, path, false)
    const file = await library.read(course.id, '学习文档/01-A.md')
    await library.save(course.id, file.path, '# Graph source\n\n[[02-B|Next lesson]]', file.version)
    const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => {
        Reflect.set(globalThis, '__BLS_STUDIO__', true)
      })
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).click()
      await page.getByRole('button', { name: 'File graph', exact: true }).click()
      const graph = page.getByRole('region', { name: 'File graph', exact: true })
      await graph.getByText('2 nodes · 1 links', { exact: true }).waitFor()
      const tools = page.getByRole('toolbar', { name: 'Reading tools', exact: true })
      await tools.getByRole('button', { name: 'Graph settings', exact: true }).click()
      const panel = page.getByRole('dialog', { name: 'Graph settings', exact: true })
      await panel.waitFor()
      const headings = panel.getByRole('button', { expanded: false })
      expect(await headings.count()).toBe(5)
      expect(await panel.getByRole('switch').count()).toBe(0)
      for (const name of ['Filters', 'Color groups', 'Appearance', 'Forces'])
        await panel.getByRole('button', { name, exact: true }).click()
      expect(await panel.getByRole('slider', { name: 'Line thickness', exact: true }).inputValue()).toBe('0.1')
      expect(await panel.getByRole('slider', { name: 'Link attraction', exact: true }).inputValue()).toBe('0.4')
      const orphan = panel.getByRole('switch', { name: 'Orphan files', exact: true })
      expect(await orphan.getAttribute('aria-checked')).toBe('false')
      const close = await tools.getByRole('button', { name: 'Collapse right sidebar', exact: true }).boundingBox()
      const more = await tools.getByRole('button', { name: 'Graph settings', exact: true }).boundingBox()
      expect(close !== null && more !== null && Math.abs(close.x - more.x) < 2 && more.y > close.y).toBe(true)
      const viewport = page.viewportSize()
      await page.setViewportSize({ width: 1000, height: 650 })
      await expect
        .poll(async () => {
          const card = await panel.boundingBox(),
            trigger = await tools.getByRole('button', { name: 'Graph settings', exact: true }).boundingBox()
          return (
            card !== null && trigger !== null && card.y >= trigger.y + trigger.height + 5 && card.y + card.height <= 639
          )
        })
        .toBe(true)
      expect(
        await tools.getByRole('button', { name: 'Graph settings', exact: true }).evaluate((button) => {
          const r = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        }),
      ).toBe(true)
      if (viewport !== null) await page.setViewportSize(viewport)
      expect({
        buttons: await tools
          .getByRole('button')
          .evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
        orphan: await orphan.getAttribute('aria-checked'),
        rendered: await graph.locator('output').innerText(),
        switches: await panel
          .getByRole('switch')
          .evaluateAll(switches => switches.map(item => item.getAttribute('aria-label'))),
      }).toMatchSnapshot()
      await orphan.click()
      await graph.getByText('3 nodes · 1 links', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'detached' })
      await tools.getByRole('button', { name: 'Graph settings', exact: true }).click()
      expect(await panel.getByRole('button', { expanded: false }).count()).toBe(5)
      await page.keyboard.press('Escape')
      await tools.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
      const edit = await page.getByRole('button', { name: 'Edit', exact: true }).boundingBox()
      const refresh = await tools.getByRole('button', { name: 'Refresh', exact: true }).boundingBox()
      expect(edit !== null && refresh !== null && edit.x + edit.width + 10 <= refresh.x).toBe(true)
      await tools.getByRole('button', { name: 'Outline', exact: true }).click()
      expect(await page.locator('iframe[title="File graph"]').count()).toBe(0)
    } finally {
      await browser.close()
    }
  }, 120_000)

  it.each(['math', 'programming', 'search failure'] as const)('writes key points directly for %s', async (scenario) => {
    const programming = scenario === 'programming'
    geometrySearchFails = scenario === 'search failure'
    const beforeSearch = geometrySearches.length
    const course = await library.create('Course key points ' + scenario)
    const path = '学习文档/01-Example.md'
    await library.createFile(course.id, path, false)
    const file = await library.read(course.id, path)
    const topic = programming ? 'Binary search' : 'Triangle area'
    const passage = programming ? 'Binary search needs sorted input.' : 'Area is half the product of base and perpendicular height.'
    const source = ['# Course 📐', '', '<!-- BL-K:BEGIN K-000001 -->', '## ' + topic, '',
      passage, '', '<!-- BL-K:END K-000001 -->', '', '## Separate topic', '', 'OTHER TOPIC OUTSIDE THE KNOWLEDGE BLOCK'].join('\r\n')
    await library.save(course.id, path, source, file.version)
    const { sessionId } = await library.session(course.id, 'learning')
    await scaffold.ctx.sessionController.selectModel({ sessionId, provider: 'studio-prompt-test', model: 'studio-model' })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).click()
      await page.locator('article').getByRole('heading', { name: topic }).evaluate((heading) => {
        const leaf = heading.querySelector('[data-source-exact=true]')!
        const range = document.createRange()
        range.selectNodeContents(leaf)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        leaf.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      })
      const toolbar = page.getByRole('toolbar', { name: 'Selection learning actions' })
      await toolbar.getByRole('button', { name: 'Key points', exact: true }).click()
      const conversation = page.locator('[data-conversation-scroll]').last()
      await conversation.getByRole('heading', { name: 'Key points in brief', exact: true }).waitFor()
      const detail = conversation.locator(programming ? 'tbody tr' : 'li')
      await detail.filter({ hasText: passage }).waitFor()
      await conversation.locator('strong').getByText('Concept', { exact: true }).waitFor()
      await conversation.locator('strong').getByText(programming ? 'Result' : 'Area formula', { exact: true }).waitFor()
      const usage = programming ? 'Pass the sorted list and target to get the matching index.' : geometryUsage
      await detail.filter({ hasText: usage }).waitFor()
      if (programming) {
        const table = conversation.getByRole('table')
        await table.getByRole('columnheader', { name: 'How to use' }).waitFor()
        expect(await table.locator('tbody tr').count()).toBe(2)
      } else {
        expect(await conversation.locator('hr').count()).toBe(1)
        expect(await detail.filter({ hasText: '→' }).count()).toBe(1)
      }
      expect(geometrySearches.slice(beforeSearch)).toEqual([programming ? algorithmQuery : geometryQuery])
      expect(await conversation.getByRole('region', { name: 'Concise explanation' }).count()).toBe(0)
      if (geometrySearchFails) {
        await conversation.getByText('The search returned no usable references.').waitFor()
      } else {
        const name = programming ? 'Read the binary search source' : 'Read the geometry source'
        expect(await conversation.getByRole('link', { name }).getAttribute('href')).toBe(programming ? algorithmSource : geometrySource)
      }
      const live = scaffold.ctx.agents.get(sessionId)!
      const toolCalls = live.session.snapshotEvents().flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
      expect(toolCalls).toEqual(['web_search'])
    } finally { await browser.close() }
  })

  it('quotes the second repeated passage in the browser and sends only this course to its separate tutor', async () => {
    const course = await library.create('Course A')
    const other = await library.create('Course B')
    await library.createFile(course.id, '学习文档/01-Complex numbers.md', false)
    const first = await library.read(course.id, '学习文档/01-Complex numbers.md')
    const source = '# Complex numbers\n\nRepeated passage.\n\nSecond: Repeated passage.\n'
    await library.save(course.id, first.path, source, first.version)
    await library.createFile(other.id, '学习文档/01-Other.md', false)
    const second = await library.read(other.id, '学习文档/01-Other.md')
    await library.save(other.id, second.path, 'OTHER COURSE SECRET', second.version)
    const generation = await library.session(course.id, 'generation')
    const learningSession = await library.session(course.id, 'learning')
    await scaffold.ctx.sessionController.selectModel({
      sessionId: learningSession.sessionId,
      provider: 'studio-prompt-test',
      model: 'studio-model',
    })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => {
        Reflect.set(globalThis, '__BLS_STUDIO__', true)
      })
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: 'Course A', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Course A', exact: true }).click()
      await page.getByRole('heading', { name: 'Complex numbers', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Open learning assistant', exact: true }).click()
      const composer = page.locator('[contenteditable="true"]:visible').last()
      await composer.fill('My unsent learning question')
      const before = adapter.requests.length
      const selectRepeatedPassage = () => page
        .locator('article p')
        .filter({ hasText: 'Second:' })
        .evaluate((element) => {
          const leaf = element.querySelector('[data-source-exact="true"]')
          const text = leaf?.firstChild
          if (text === null || text === undefined) throw new Error('Source leaf is unavailable')
          const start = text.textContent?.indexOf('Repeated passage.') ?? -1
          if (start < 0) throw new Error('Repeated source text is unavailable')
          const range = document.createRange()
          range.setStart(text, start)
          range.setEnd(text, start + 'Repeated passage.'.length)
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
          element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        })
      await selectRepeatedPassage()
      const floating = page.getByRole('toolbar', { name: 'Selection learning actions', exact: true })
      const explain = floating.getByRole('button', { name: 'Explain', exact: true })
      await explain.waitFor()
      expect(await explain.isEnabled()).toBe(true)
      const box = await floating.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      const mediaDir = join(library.root, course.id, '附件')
      await mkdir(mediaDir, { recursive: true })
      await writeFile(join(mediaDir, 'example-frame.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
      await explain.click()
      await page.getByText('Studio model request accepted.', { exact: true }).waitFor()
      const learning = learningSession.sessionId
      expect(learning).not.toBe(generation.sessionId)
      expect(await composer.innerText()).toContain('My unsent learning question')
      expect(await page.getByRole('button', { name: 'Ask about selection', exact: true }).count()).toBe(0)
      const controls = page.getByRole('toolbar', { name: 'Reading tools', exact: true })
      const controlBox = await controls.boundingBox()
      await controls.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
      await controls.getByRole('button', { name: 'Expand right sidebar', exact: true }).waitFor()
      expect(await controls.boundingBox()).toEqual(controlBox)
      await controls.getByRole('button', { name: 'Expand right sidebar', exact: true }).click()
      await composer.waitFor()
      expect(await composer.innerText()).toContain('My unsent learning question')
      const editorBox = await composer.boundingBox()
      expect(editorBox!.y).toBeGreaterThan(600)
      const request = adapter.requests[before]
      if (request === undefined) throw new Error('The tutor did not request a model')
      const modelText = request.messages
        .filter(message => message.role === 'user')
        .flatMap(message => message.content)
        .flatMap(block => (block.type === 'text' ? [block.text] : []))
        .join('\n')
      expect(modelText).toContain(`"courseId":"${course.id}"`)
      expect(modelText).toContain(`"start":${source.lastIndexOf('Repeated passage.')}`)
      expect(modelText).toContain('Repeated passage.')
      expect(modelText).toContain(explainInstructions)
      expect(modelText).not.toContain('OTHER COURSE SECRET')
      const agent = scaffold.ctx.agents.get(learning)
      if (agent === undefined) throw new Error('The tutor Agent is unavailable')
      expect(
        scaffold.ctx.tools
          .schemas(agent)
          .map(tool => tool.name)
          .sort(),
      ).toEqual(['course_read', 'study_show', 'study_skill', 'web_fetch', 'web_search'])
      const toolReplies = adapter.requests.slice(before).flatMap(request => request.messages
        .filter(message => message.role === 'tool').flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])))
      expect(toolReplies).toContainEqual(expect.stringContaining('讲清学习者当前的知识疑问'))
      expect(toolReplies.join('\n')).not.toContain('Legacy Documents skill')
      expect(toolReplies).toContainEqual(expect.stringContaining('<skill_content name="study-explain">'))
      expect(await page.locator('[data-conversation-scroll]').innerText()).not.toContain(explainInstructions)
      expect(await page.getByText('My unsent learning question', { exact: true }).count()).toBe(1)
      expect((await library.overview(course.id)).files.filter(file => file.path.startsWith('笔记/'))).toHaveLength(0)
      const note = page.getByRole('button', { name: 'Save to notes', exact: true })
      await note.waitFor()
      expect(await page.getByRole('button', { name: 'Good response', exact: true }).count()).toBe(0)
      const readerFont = await page
        .locator('article')
        .first()
        .evaluate((element) => {
          const s = getComputedStyle(element)
          return { font: s.fontFamily, size: s.fontSize, line: s.lineHeight }
        })
      const tutorFont = await page.getByText('Studio model request accepted.', { exact: true }).evaluate((element) => {
        const s = getComputedStyle(element)
        return { font: s.fontFamily, size: s.fontSize, line: s.lineHeight }
      })
      expect(tutorFont).toEqual(readerFont)
      await note.click()
      const dialog = page.getByRole('dialog', { name: 'Save to notes', exact: true })
      await dialog.getByRole('button', { name: 'Prepare preview', exact: true }).click()
      await dialog.getByRole('textbox', { name: 'Note content', exact: true }).fill('First reviewed note')
      await dialog.getByRole('button', { name: 'Append to notes', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
      expect((await library.read(course.id, '笔记/01-Complex numbers-笔记.md')).text).toContain('First reviewed note')
      await note.click()
      await dialog.getByRole('button', { name: 'Multiple', exact: true }).click()
      await dialog.getByRole('button', { name: 'Prepare preview', exact: true }).click()
      await dialog.getByRole('textbox', { name: 'Note content', exact: true }).fill('Second reviewed note')
      await dialog.getByRole('button', { name: 'Append to notes', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
      const noteText = (await library.read(course.id, '笔记/01-Complex numbers-笔记.md')).text
      expect(noteText).toContain('First reviewed note')
      expect(noteText).toContain('Second reviewed note')
      expect((await library.overview(other.id)).files.some(file => file.path.startsWith('笔记/'))).toBe(false)

      const display = page.locator('figure').filter({ hasText: 'Source positions' })
      const first = display.getByRole('img', { name: 'First visual' })
      await expect.poll(() => first.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
      await display.getByRole('button', { name: 'Play', exact: true }).click()
      await display.getByRole('img', { name: 'Second visual' }).waitFor()
      await display.getByRole('button', { name: 'Pause', exact: true }).click()
      const image = display.getByRole('img', { name: 'Second visual' })
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1)
      expect(await display.getByRole('slider').count()).toBe(0)
      await display.getByRole('button', { name: 'Next step', exact: true }).click()
      await display.getByRole('img', { name: 'Third visual' }).waitFor()

      await page.reload()
      await page.getByRole('button', { name: 'Course A', exact: true }).click()
      await page.getByRole('heading', { name: 'Complex numbers', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Open learning assistant', exact: true }).click()
      await page.getByRole('img', { name: 'First visual' }).waitFor()
    } finally {
      await browser.close()
    }
  })
  it.each(exampleDemos)('concretizes a selection with a $mode visual in the learning assistant', async (demo) => {
    const course = await library.create(demo.course)
    await library.createFile(course.id, exampleLesson, false)
    const file = await library.read(course.id, exampleLesson)
    const context = 'context' in demo ? `\n\n${demo.context}` : ''
    await library.save(course.id, file.path, `# 课堂概念\n\n${demo.passage}${context}`, file.version)
    const learning = await library.session(course.id, 'learning')
    await scaffold.ctx.sessionController.selectModel({ sessionId: learning.sessionId, provider: 'studio-prompt-test', model: 'studio-model' })
    const before = adapter.requests.length
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE, timezoneId: 'Asia/Shanghai' })
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: demo.course, exact: true }).click()
      await page.locator('article p').filter({ hasText: demo.passage }).evaluate((element) => {
        const leaf = element.querySelector('[data-source-exact="true"]')
        if (leaf === null) throw new Error('The selected source leaf is unavailable')
        const range = document.createRange()
        range.selectNodeContents(leaf)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      })
      const toolbar = page.getByRole('toolbar', { name: '选段学习操作', exact: true })
      await toolbar.getByRole('button', { name: '具象化', exact: true }).click()
      const conversation = page.locator('[data-conversation-scroll]')
      await conversation.getByText(demo.goal, { exact: true }).waitFor()
      await conversation.getByText(demo.example, { exact: true }).waitFor()
      const figure = conversation.locator('figure').filter({ has: page.getByText(demo.display.title, { exact: true }) })
      const firstFrame = figure.getByRole('img', { name: demo.display.frames[0].label, exact: true })
      await expect.poll(() => firstFrame.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(320)
      expect(await figure.count()).toBe(1)
      expect(await figure.getByRole('slider').count()).toBe(0)
      expect(await figure.evaluate((node, prose) => {
        const paragraph = [...document.querySelectorAll('[data-conversation-scroll] p')].find(item => item.textContent === prose)
        return paragraph !== undefined && Boolean(paragraph.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
      }, demo.example)).toBe(true)

      if (demo.mode === 'animation') {
        const initial = await firstFrame.screenshot({ animations: 'allow' })
        await expect.poll(async () => initial.equals(await firstFrame.screenshot({ animations: 'allow' })), { timeout: 5000 })
          .toBe(false)
      }
      if (demo.mode === 'steps') {
        const original = await firstFrame.getAttribute('src')
        await figure.getByRole('button', { name: '下一步', exact: true }).click()
        const second = figure.getByRole('img', { name: demo.display.frames[1].label, exact: true })
        await second.waitFor()
        expect(await second.getAttribute('src')).not.toBe(original)
        await figure.getByRole('button', { name: '上一步', exact: true }).click()
        expect(await firstFrame.getAttribute('src')).toBe(original)
      }
      const requests = adapter.requests.slice(before)
      const prompt = JSON.stringify(requests[0]?.messages)
      expect(prompt).toContain('study-example')
      expect(prompt).toContain(demo.passage)
      const toolResults = requests.at(-1)?.messages.filter(message => message.role === 'tool') ?? []
      expect(JSON.stringify(toolResults)).toContain('Visual media displayed in the learning conversation.')
      if ('context' in demo) expect(JSON.stringify(toolResults)).toContain(demo.context)
    } finally {
      await browser.close()
    }
  })

  it('authors, blindly reviews, resumes, freezes, retests and publishes a course assessment', async () => {
    const course = await library.create('Assessment lifecycle regression')
    const path = '课程文档/知识内容.md'
    const feedback = '课程文档/学习反馈.md'
    await library.createFile(course.id, path, false)
    const file = await library.read(course.id, path)
    await library.save(course.id, path, [
      '# 知识内容', '<!-- BL-CHAPTER:BEGIN KC-001 -->', '## 向量', 'KC-001 ^KC-001',
      '<!-- BL-K:BEGIN K-000001 -->', '### 向量的和', 'K-000001 ^K-000001', '向量求和时，对应坐标分量分别相加。',
      '<!-- BL-K:END K-000001 -->',
      '<!-- BL-K:BEGIN K-000002 -->', '### 线性无关', 'K-000002 ^K-000002', '只有全零系数才能使线性组合为零。',
      '<!-- BL-K:END K-000002 -->', '<!-- BL-CHAPTER:END KC-001 -->',
    ].join('\n\n'), file.version)
    await library.createFile(course.id, feedback, false)
    const original = await library.read(course.id, feedback)
    await library.save(course.id, feedback, '# 学习反馈\n\n手写内容。\n', original.version)
    await writeFile(join(library.root, course.id, '_工作区', '打包检查.json'), JSON.stringify({ mode: 'packaged', passed: true }))
    const learning = await library.session(course.id, 'assessment')
    await scaffold.ctx.sessionController.selectModel({ sessionId: learning.sessionId, provider: 'studio-prompt-test', model: 'studio-model' })

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      const courseButton = page.getByRole('button', { name: course.name, exact: true })
      const entry = page.getByRole('button', { name: 'Assessment and feedback', exact: true })
      await courseButton.click()
      await page.locator('[data-tree-path="课程文档/知识内容.md"]').click()
      await page.locator('article p').filter({ hasText: '对应坐标分量分别相加' }).evaluate((element) => {
        const leaf = element.querySelector('[data-source-exact="true"]')
        if (leaf === null) throw new Error('The knowledge source leaf is unavailable')
        const range = document.createRange()
        range.selectNodeContents(leaf)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      })
      await page.getByRole('toolbar', { name: 'Selection learning actions', exact: true }).getByRole('button', { name: 'Quiz', exact: true }).click()
      await page.getByLabel('Selected assessment', { exact: true }).getByText('向量的和', { exact: true }).waitFor()
      await page.getByRole('checkbox', { name: '向量 · 向量的和', exact: true }).waitFor()
      await page.getByRole('region', { name: 'Assessment knowledge map' }).getByRole('button', { name: '向量的和', exact: true }).click()
      const endpoint = new URL('/api/better-learning/courses', scaffold.authenticatedUrl).href
      const send = async (command: AssessmentCommand) => {
        const response = await page.request.post(endpoint, { data: { action: 'assessment-command', id: course.id,
          operationId: randomUUID(), expectedRevision: (await read()).revision, command } })
        if (!response.ok()) throw new Error(await response.text())
        return await response.json() as AssessmentCommandResult
      }
      const read = async () => {
        const response = await page.request.post(endpoint, { data: { action: 'view', kind: 'assessment', id: course.id, known: '', path: '' } })
        if (!response.ok()) throw new Error(await response.text())
        const result = await response.json() as { value: { assessment: AssessmentView } }
        return result.value.assessment
      }
      await send({ kind: 'confirm-scope', selected: 'K-000001', scope: 'chapter', mode: 'closed', confirmDelivery: true })
      await send({ kind: 'prepare-questions', knowledgeId: 'K-000001' })
      const prepared = (await read()).round!.targets
      expect(prepared[1]?.questions).toHaveLength(0)
      expect(prepared[0]?.plan).toMatchObject({ method: 'structured', requiredQuestions: 4 })
      expect(prepared[0]?.questions.map(question => [question.kind, question.status, question.blind])).toEqual([
        ['number', 'passed', 'independent'], ['number', 'passed', 'independent'],
        ['choice', 'passed', 'independent'], ['open', 'provisional', 'unavailable'],
      ])
      expect(await page.locator('select[name="method"], select[name="secondary"], select[name="required"]').count()).toBe(0)
      expect(await page.getByText('Delivery scorecard', { exact: true }).count()).toBe(0)
      const assessmentRequests = adapter.requests.filter(request => request.messages.some(message => message.role === 'user'
        && message.content.some(block => block.type === 'text' && assessmentFixtureReply(block.text) !== undefined)))
      expect(assessmentRequests.some(request => request.model === 'studio-review-model')).toBe(true)
      expect(assessmentRequests.every(request => request.maxTokens === undefined)).toBe(true)
      const start = page.getByRole('button', { name: 'Start attempt', exact: true }).and(page.locator(':enabled'))
      await start.click()
      await page.getByRole('button', { name: 'Release next question', exact: true }).click()
      await page.getByText(assessmentQuestions[0]!, { exact: true }).waitFor()
      expect(await page.getByRole('region', { name: 'Assessment conversation' }).count()).toBe(0)
      const active = (await read()).round!.attempt!
      expect(active.formal).toBe(true)
      expect(active.total).toBe(4)
      expect(JSON.stringify(await read())).not.toContain(assessmentShort)
      await page.getByRole('button', { name: 'Pause attempt', exact: true }).click()
      await page.getByRole('button', { name: 'Resume attempt', exact: true }).waitFor()
      await page.reload()
      await courseButton.click()
      await entry.click()
      await page.getByRole('button', { name: 'Resume attempt', exact: true }).click()
      await expect.poll(async () => (await read()).round?.attempt?.next?.releaseId).toBe(active.next!.releaseId)
      await page.getByLabel('Response', { exact: true }).fill('4')
      await page.getByLabel(/Self-rated confidence/u).selectOption('high')
      await page.getByRole('button', { name: 'Submit response', exact: true }).click()
      await page.getByRole('button', { name: 'Release next question', exact: true }).click()
      await page.getByLabel('Response', { exact: true }).fill('3')
      await page.getByLabel(/Self-rated confidence/u).selectOption('high')
      await page.getByRole('button', { name: 'Submit response', exact: true }).click()
      await page.getByRole('button', { name: 'Release next question', exact: true }).click()
      await page.getByText(assessmentChoice, { exact: true }).waitFor()
      await page.getByRole('radio', { name: 'A. 同轴对应' }).check()
      await page.getByLabel(/Self-rated confidence/u).selectOption('high')
      await page.getByRole('button', { name: 'Submit response', exact: true }).click()
      await page.getByRole('button', { name: 'Release next question', exact: true }).click()
      await page.getByText(assessmentShort, { exact: true }).waitFor()
      await page.getByLabel('Response', { exact: true }).fill('两个坐标轴各自有对应的基向量。')
      await page.getByRole('button', { name: 'Submit response', exact: true }).click()
      await page.getByRole('button', { name: 'Hand in', exact: true }).click()
      await page.getByRole('button', { name: 'Freeze round evidence', exact: true }).click()
      await expect.poll(async () => (await read()).mastery[0]?.level).toBe(1)

      await send({ kind: 'prepare-questions', knowledgeId: 'K-000001' })
      await send({ kind: 'schedule-recheck', knowledgeId: 'K-000001' })
      const recheck = (await read()).round!.attempt!.id
      for (const response of ['2', '3']) {
        await send({ kind: 'release-question', attemptId: recheck })
        const releaseId = (await read()).round!.attempt!.next!.releaseId
        await send({ kind: 'submit-answer', attemptId: recheck, releaseId, answer: response, skipped: false, confidence: 'high', help: false })
      }
      await send({ kind: 'finish-attempt', attemptId: recheck })
      await send({ kind: 'freeze-round' })
      expect((await read()).mastery[0]).toMatchObject({ level: 2, confirmations: 2, confidence: 'high' })
      await page.getByText('向量的和 · Can explain', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Preview learning feedback', exact: true }).click()
      await page.getByRole('button', { name: 'Confirm publication', exact: true }).click()
      await expect.poll(async () => (await library.read(course.id, feedback)).text.includes('能复述')).toBe(true)
      const written = await library.read(course.id, feedback)
      expect(written.text).toContain('手写内容。')
      expect(written.text.match(/BL-VERIFY:BEGIN/gu)).toHaveLength(1)
      expect(written.text).not.toContain('线性无关')

      await send({ kind: 'confirm-scope', selected: 'K-000002', scope: 'knowledge', mode: 'practice', confirmDelivery: true })
      await page.getByRole('region', { name: 'Assessment knowledge map' }).getByRole('button', { name: '线性无关', exact: true }).click()
      let preparationRequests = 0
      await page.route('**/api/better-learning/courses', async (route) => {
        const input = route.request().postDataJSON() as { action?: string } | null
        if (input?.action === 'assessment-prepare' && ++preparationRequests === 2) await route.abort('failed')
        else await route.continue()
      })
      await page.getByRole('button', { name: 'Generate a complete question set', exact: true }).click()
      await expect.poll(async () => (await read()).round?.targets[0]?.plan?.method).toBe('dialogue')
      await expect.poll(() => preparationRequests, { timeout: 6000 }).toBeGreaterThanOrEqual(3)
      const modelCalls = adapter.requests.length
      await start.click()
      await page.getByRole('button', { name: 'Release next question', exact: true }).click()
      await page.getByRole('heading', { name: 'Feynman explanation 1 / 1', exact: true }).waitFor()
      await page.getByText(feynmanPrompt, { exact: true }).waitFor()
      expect(JSON.stringify(await read())).not.toContain(feynmanFollowup)
      expect(await page.getByLabel(/Self-rated confidence/u).count()).toBe(0)
      const explanation = '每个向量的方向贡献都无法由其他向量完全抵消。'
      await page.getByLabel('Response', { exact: true }).fill(explanation)
      await page.getByRole('button', { name: 'Submit response', exact: true }).click()
      await page.getByText(explanation, { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Pause attempt', exact: true }).click()
      await page.getByRole('button', { name: 'Resume attempt', exact: true }).waitFor()
      await page.reload()
      await courseButton.click()
      await entry.click()
      await page.getByRole('button', { name: 'Resume attempt', exact: true }).click()
      const response = '（1，0）和（2，0）同向，后者可以用前者乘以 2 表出。'
      await page.getByLabel(feynmanFollowup, { exact: true }).fill(response)
      await page.getByRole('button', { name: 'Save explanation', exact: true }).click()
      await page.getByRole('button', { name: 'Hand in', exact: true }).click()
      await expect.poll(async () => (await read()).round?.attempt?.review[0]).toMatchObject({ answer: explanation, reason: response })
      expect(adapter.requests.length).toBe(modelCalls)
    } finally { await browser.close() }
  }, 120_000)

  it('opens a separate assessment workspace with a course tree, Agent and draggable knowledge map', async () => {
    const course = await library.create('Assessment framework regression')
    const source = '课程文档/知识内容.md'
    const question = '测验反馈/向量与空间/向量加法/题目一.md'
    await library.createFile(course.id, source, false)
    const original = await library.read(course.id, source)
    const chapters = [
      ['KC-01', '向量与空间', ['K-000001', '向量加法'], ['K-000002', '向量长度']],
      ['KC-02', '坐标变换', ['K-000003', '变换矩阵'], ['K-000004', '坐标原点']],
    ] as const
    await library.save(course.id, source, ['# 知识内容', ...chapters.flatMap(([id, title, ...blocks]) => [
      `<!-- BL-CHAPTER:BEGIN ${id} -->`, `## ${title}`, `${id} ^${id}`,
      ...blocks.flatMap(([key, heading]) => [`<!-- BL-K:BEGIN ${key} -->`, `### ${heading}`, `${key} ^${key}`, '知识点正文。', `<!-- BL-K:END ${key} -->`]),
      `<!-- BL-CHAPTER:END ${id} -->`,
    ])].join('\n\n'), original.version)
    await library.createFile(course.id, question, false)
    const reading = await library.session(course.id, 'learning')
    const assessment = await library.session(course.id, 'assessment')
    expect(assessment.sessionId).not.toBe(reading.sessionId)
    await scaffold.ctx.sessionController.selectModel({ sessionId: assessment.sessionId, provider: 'studio-prompt-test', model: 'studio-model' })

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).click()
      await page.getByRole('heading', { name: '知识内容', exact: true }).waitFor()
      expect(await page.getByRole('treeitem', { name: '测验反馈', exact: true }).count()).toBe(0)
      await page.getByRole('button', { name: 'Assessment and feedback', exact: true }).click()
      const tree = page.getByRole('tree', { name: 'Assessment files' })
      const file = tree.getByRole('treeitem', { name: '题目一.md' })
      expect(await file.getAttribute('aria-level')).toBe('4')
      await tree.getByRole('treeitem', { name: '坐标变换', exact: true }).waitFor()
      await tree.getByRole('treeitem', { name: '向量长度', exact: true }).waitFor()
      const map = page.getByRole('region', { name: 'Assessment knowledge map' })
      const vector = map.getByRole('button', { name: '向量加法', exact: true })
      const matrix = map.getByRole('button', { name: '变换矩阵', exact: true })
      await vector.waitFor()
      expect(await map.locator('svg path').count()).toBe(6)
      await matrix.click()
      const target = page.getByLabel('Selected assessment', { exact: true })
      expect(await target.innerText()).toContain('坐标变换 › 变换矩阵')
      expect(await matrix.getAttribute('aria-current')).toBe('location')
      await file.getByRole('button', { name: '题目一.md' }).click()
      expect(await target.innerText()).toContain('向量与空间 › 向量加法 › 题目一.md')
      expect(await vector.getAttribute('aria-current')).toBe('location')
      const before = (await vector.boundingBox())!.width
      await map.getByRole('button', { name: 'Zoom in' }).click()
      await expect.poll(async () => (await vector.boundingBox())!.width).toBeGreaterThan(before)
      await map.getByRole('button', { name: 'Zoom in' }).click()
      const viewport = map.locator('[data-fit-width]')
      const bounds = (await viewport.boundingBox())!
      const scrollStart = await viewport.evaluate(element => element.scrollLeft)
      await page.mouse.move(bounds.x + 112, bounds.y + 8)
      await page.mouse.down()
      await page.mouse.move(bounds.x + 16, bounds.y + 8, { steps: 6 })
      await page.mouse.up()
      await expect.poll(() => viewport.evaluate(element => element.scrollLeft)).toBeGreaterThan(scrollStart)

      const conversation = page.getByRole('region', { name: 'Assessment conversation' })
      const composer = conversation.locator('[contenteditable="true"]').last()
      await composer.fill('Assessment agent smoke check.')
      await composer.press('Enter')
      await conversation.getByText('Studio model request accepted.', { exact: true }).waitFor()
      const active = scaffold.ctx.agents.get(assessment.sessionId)
      expect(active?.session.header.agentPreset).toBe('better-learning-assessment')
      await page.getByRole('button', { name: 'Course reading', exact: true }).click()
      await page.getByRole('heading', { name: '知识内容', exact: true }).waitFor()
      expect(await page.getByRole('treeitem', { name: '测验反馈', exact: true }).count()).toBe(0)
      await page.getByRole('button', { name: 'Assessment and feedback', exact: true }).click()
      await conversation.getByText('Studio model request accepted.', { exact: true }).waitFor()
    } finally {
      await browser.close()
    }
  })

  it('opens core knowledge as linked flashcards and centers, flips and drags them', async () => {
    const course = await library.create('Core canvas regression')
    const lesson = '学习文档/01-积分.md'
    const deck = '核心知识点.md'
    await library.createFile(course.id, lesson, false)
    await library.createFile(course.id, deck, false)
    const lessonFile = await library.read(course.id, lesson)
    await library.save(course.id, lesson, '# 积分讲义\n\nL-01 ^L-01\n\n将小区间的面积相加。', lessonFile.version)
    const deckFile = await library.read(course.id, deck)
    await library.save(course.id, deck, [
      '# 核心知识点', '<!-- BL-KP:BEGIN KP-01 -->', '## 积分', 'KP-01 ^KP-01', '### 检索提示', '面积如何计算？',
      '### 核对与纠错', '把小区间的面积相加，再取极限。', '### 回补与应用入口',
      '[[学习文档/01-积分#^L-01|回到积分讲义]] 和 [[核心知识点#^KP-02|极限]]', '<!-- BL-KP:END KP-01 -->',
      '<!-- BL-KP:BEGIN KP-02 -->', '## 极限', 'KP-02 ^KP-02', '### 问题', '如何理解逼近？',
      '### 解答', '差值可以任意小。', '<!-- BL-KP:END KP-02 -->',
      '<!-- BL-KP:BEGIN KP-03 -->', '## 数列', 'KP-03 ^KP-03', '### 问题', '数列是什么？',
      '### 解答', '依次排列的一组数。', '<!-- BL-KP:END KP-03 -->',
    ].join('\n\n'), deckFile.version)

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).click()
      await page.getByRole('heading', { name: '积分讲义', exact: true }).waitFor()
      await page.getByRole('button', { name: deck, exact: true }).click()
      const canvas = page.getByRole('region', { name: 'Core knowledge canvas' })
      await canvas.waitFor()
      const first = canvas.locator('[data-core-card="KP-01"]')
      const second = canvas.locator('[data-core-card="KP-02"]')
      await first.getByText('面积如何计算？', { exact: true }).waitFor()
      expect(await canvas.locator('svg > path').count()).toBe(1)
      const initial = (await first.boundingBox())!
      const box = (await canvas.boundingBox())!
      expect(initial.width / initial.height).toBeCloseTo(16 / 9, 2)
      expect(Math.abs(initial.x + initial.width / 2 - (box.x + box.width / 2))).toBeLessThan(2)
      await first.getByText('Confidence · Pending', { exact: true }).waitFor()
      const directory = page.getByRole('navigation', { name: 'Card directory' })
      await directory.getByRole('button', { name: '极限', exact: true }).click()
      await expect.poll(async () => {
        const a = (await canvas.boundingBox())!
        const b = (await second.boundingBox())!
        return Math.hypot(b.x + b.width / 2 - (a.x + a.width / 2), b.y + b.height / 2 - (a.y + a.height / 2))
      }).toBeLessThan(3)
      const normalWidth = (await second.boundingBox())!.width
      await canvas.getByRole('button', { name: 'Zoom out' }).click()
      await expect.poll(async () => (await second.boundingBox())!.width).toBeLessThan(normalWidth)
      await directory.getByRole('button', { name: '极限', exact: true }).click()
      await expect.poll(async () => Math.abs((await second.boundingBox())!.width - normalWidth)).toBeLessThan(1)
      const viewport = (await canvas.boundingBox())!
      const beforePan = (await second.boundingBox())!.x
      await page.mouse.move(viewport.x + 12, viewport.y + 12)
      await page.mouse.down()
      await page.mouse.move(viewport.x + 84, viewport.y + 30, { steps: 6 })
      await page.mouse.up()
      await expect.poll(async () => (await second.boundingBox())!.x - beforePan).toBeGreaterThan(60)
      await canvas.getByRole('button', { name: 'Fit all cards' }).click()
      const source = first.locator('[data-card-grip]').first()
      const target = second.locator('[data-card-grip]').first()
      await expect.poll(async () => {
        const a = (await canvas.boundingBox())!
        const b = (await first.boundingBox())!
        const c = (await second.boundingBox())!
        return b.x >= a.x + 32 && c.x + c.width <= a.x + a.width - 32
      }).toBe(true)
      const curve = canvas.locator('svg > path')
      const beforeCurve = await curve.getAttribute('d')
      const beforeNeighbor = await second.evaluate(element => element.getAttribute('style'))
      const from = (await source.boundingBox())!
      const to = (await target.boundingBox())!
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
      await expect.poll(() => first.getAttribute('data-lifted')).toBe('true')
      expect(await curve.getAttribute('d')).not.toBe(beforeCurve)
      expect(await second.evaluate(element => element.getAttribute('style'))).not.toBe(beforeNeighbor)
      await page.mouse.up()
      await expect.poll(() => first.getAttribute('data-lifted')).toBeNull()
      await expect.poll(async () => {
        const a = (await first.boundingBox())!
        const b = (await second.boundingBox())!
        return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
      }).toBe(true)
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
      await directory.getByRole('button', { name: '积分', exact: true }).click()
      await first.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Neon lime' }).click()
      await expect.poll(() => first.getAttribute('data-card-color')).toBe('lime')
      await first.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Create link' }).click()
      await directory.getByRole('button', { name: '数列', exact: true }).click()
      await canvas.locator('[data-core-card="KP-03"]').click()
      await expect.poll(() => canvas.locator('svg > path').count()).toBe(2)
      expect((await library.read(course.id, deck)).text).toContain('<!-- studio-card-link: KP%2D03 -->')
      await expect.poll(async () => (await library.readCoreCardLayout(course.id, deck))?.positions.some(item => item.id === 'KP-01'
        && item.color === 'lime' && Math.abs(item.x) + Math.abs(item.y) > 10)).toBe(true)
      const currentDeck = await library.read(course.id, deck)
      await library.save(course.id, deck, currentDeck.text.replace('<!-- BL-KP:END KP-01 -->',
        '### 掌握度快照\n\n置信度：高\n\n<!-- BL-KP:END KP-01 -->'), currentDeck.version)
      await page.reload()
      await page.getByRole('button', { name: course.name, exact: true }).click()
      if (await canvas.count() === 0) await page.getByRole('button', { name: deck, exact: true }).click()
      await expect.poll(() => canvas.locator('svg > path').count()).toBe(2)
      await expect.poll(() => first.getAttribute('data-card-color')).toBe('lime')
      await first.getByText('Confidence · 高', { exact: true }).waitFor()
      const savedPosition = (await library.readCoreCardLayout(course.id, deck))?.positions.find(item => item.id === 'KP-01')
      const restored = await first.evaluate((element) => {
        const style = (element as HTMLElement).style
        return [Number.parseFloat(style.left), Number.parseFloat(style.top)]
      })
      expect(restored[0]).toBeCloseTo(savedPosition?.x ?? NaN, 1)
      expect(restored[1]).toBeCloseTo(savedPosition?.y ?? NaN, 1)
      await first.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Remove link' }).click()
      await page.getByRole('menuitem', { name: '数列', exact: true }).click()
      await expect.poll(() => canvas.locator('svg > path').count()).toBe(1)
      expect((await library.read(course.id, deck)).text).not.toContain('<!-- studio-card-link: KP%2D03 -->')
      await first.click()
      await expect.poll(() => first.getAttribute('data-flipped')).toBe('true')
      await first.getByRole('heading', { name: 'Review and application links' }).waitFor()
      await first.click({ position: { x: 28, y: 22 } })
      await expect.poll(() => first.getAttribute('data-flipped')).toBeNull()
      await first.click({ position: { x: 28, y: 22 } })
      await first.getByRole('button', { name: '回到积分讲义', exact: true }).click()
      await page.getByRole('heading', { name: '积分讲义', exact: true }).waitFor()
      expect(await canvas.count()).toBe(0)
    } finally {
      await browser.close()
    }
  })

  it('maps the outline in the right sidebar and navigates from its colored branches', async () => {
    const course = await library.create('Mind map regression')
    const path = '学习文档/01-导图.md'
    await library.createFile(course.id, path, false)
    const file = await library.read(course.id, path)
    const filler = ('A paragraph with enough material to separate the headings. '.repeat(10) + '\n\n').repeat(5)
    await library.save(course.id, path, '# 导图讲义\n\n## 第一分支\n\n' + filler
      + '### 第一分支的子项\n\n' + filler + '## 第二分支\n\n' + filler + filler, file.version)
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).click()
      const reader = page.locator('article[data-course-document]')
      await reader.getByRole('heading', { name: '导图讲义', exact: true }).waitFor()
      const controls = page.getByRole('toolbar', { name: 'Reading tools' })
      const names = await controls.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
      expect(names.slice(0, 3)).toEqual(['Refresh', 'Mind map', 'Outline'])
      await controls.getByRole('button', { name: 'Mind map', exact: true }).click()
      const map = page.getByRole('region', { name: 'Mind map' })
      const root = map.getByRole('button', { name: '导图讲义', exact: true })
      const branch = map.getByRole('button', { name: '第一分支', exact: true })
      const child = map.getByRole('button', { name: '第一分支的子项', exact: true })
      const target = map.getByRole('button', { name: '第二分支', exact: true })
      await root.waitFor()
      expect((await child.boundingBox())!.x).toBeGreaterThan((await branch.boundingBox())!.x)
      expect(await map.locator('svg path').count()).toBe(3)
      expect(await map.locator('svg path').evaluateAll(nodes => new Set(nodes.map(node => getComputedStyle(node).stroke)).size)).toBe(2)
      const before = (await root.boundingBox())!.width
      await map.getByRole('button', { name: 'Zoom in' }).click()
      await expect.poll(async () => (await root.boundingBox())!.width).toBeGreaterThan(before)
      await map.getByRole('button', { name: 'Zoom out' }).click()
      await expect.poll(async () => Math.abs((await root.boundingBox())!.width - before)).toBeLessThan(0.5)
      await target.click()
      await expect.poll(() => target.getAttribute('aria-current')).toBe('location')
      await expect.poll(async () => reader.getByRole('heading', { name: '第二分支', exact: true }).evaluate((heading) => {
        const article = heading.closest('article')!
        return Math.abs(heading.getBoundingClientRect().top - article.getBoundingClientRect().top)
      })).toBeLessThan(2)
    } finally {
      await browser.close()
    }
  })

  it('fits a fixed-size HTML demo and its expanding controls in the reading pane', async () => {
    const course = await library.create('Fit course demos')
    const path = '学习文档/01-demo.md'
    const asset = '附件/可视化/fit.html'
    await library.createFile(course.id, path, false)
    const original = await library.read(course.id, path)
    const folder = join(library.root, course.id, '附件', '可视化')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'fit.html'), [
      '<!doctype html><meta charset="utf-8"><style>body{margin:0}main{width:1080px;margin:24px auto}'
        + 'section{height:720px}aside{height:280px}</style>',
      '<main><section>Full stage</section><button>Toggle detail</button><aside hidden>Extra detail</aside></main>',
      '<script>document.querySelector("button").onclick=()=>{const item=document.querySelector("aside");item.hidden=!item.hidden}</script>',
    ].join(''))
    await library.save(course.id, path, '# Demo sizing\n\n```course-figure\n'
      + JSON.stringify({ path: asset, alt: 'Resizable HTML demo' }) + '\n```\n\nAfter the demo.', original.version)
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.setViewportSize({ width: 1300, height: 740 })
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).click()
      const iframe = page.locator('iframe[title="Resizable HTML demo"]')
      const demo = page.frameLocator('iframe[title="Resizable HTML demo"]')
      const dimensions = () => iframe.evaluate((frame: HTMLIFrameElement) => {
        const box = frame.getBoundingClientRect(),
          holder = frame.parentElement!.getBoundingClientRect(),
          reader = frame.closest<HTMLElement>('[data-course-reader-viewport]')!
        return { width: frame.clientWidth, height: frame.clientHeight, fits: box.height <= reader.clientHeight
          && box.left >= holder.left - 1 && box.right <= holder.right + 1 && box.bottom <= holder.bottom + 1 }
      })
      const contents = () => demo.locator('main').evaluate(stage => ({
        height: Math.ceil(stage.getBoundingClientRect().bottom),
        noScroll: document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth,
      }))
      const expectFit = async (minimum: number) => expect.poll(async () => {
        const frame = await dimensions()
        const page = await contents()
        const visible = frame.fits && frame.height >= minimum && frame.height >= page.height
        return { visible, noScroll: page.noScroll, width: frame.width }
      }).toEqual({ visible: true, noScroll: true, width: 1080 })
      await expectFit(720)
      const before = await dimensions()
      const toggle = demo.getByRole('button', { name: 'Toggle detail', exact: true })
      const reveal = () => iframe.evaluate(frame => frame.scrollIntoView({ block: 'center' }))
      await reveal()
      // A collapsed trailing margin used to enter the reported height only while the document overflowed.
      const resizes = await iframe.evaluate(async (frame) => {
        let changes = 0
        const observer = new MutationObserver((records) => { changes += records.length })
        observer.observe(frame, { attributeFilter: ['style'] })
        await new Promise<void>(resolve => setTimeout(resolve, 550))
        observer.disconnect()
        return changes
      })
      expect(resizes).toBe(0)
      await toggle.click()
      await expectFit(1000)
      await page.setViewportSize({ width: 1000, height: 590 })
      await expectFit(1000)
      expect((await dimensions()).height).toBeGreaterThan(before.height)
      await reveal()
      await toggle.click()
      await expectFit(720)
      await expect.poll(async () => (await dimensions()).height).toBe(before.height)
    } finally {
      await browser.close()
    }
  })

  it('moves and reconnects the AVL subtree with previous and next arrows', async () => {
    const course = await library.create('AVL lesson')
    await library.createFile(course.id, '学习文档/01-AVL.md', false)
    const document = await library.read(course.id, '学习文档/01-AVL.md')
    const visualDirectory = join(library.root, course.id, '附件', '可视化')
    await mkdir(visualDirectory, { recursive: true })
    await copyFile(toolkit, join(visualDirectory, 'slope.html'))
    await writeFile(join(visualDirectory, 'generated.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><style>rect { fill: blue }</style><rect width="12" height="12"/></svg>')
    await writeFile(join(visualDirectory, 'original.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
    const figure = (path: string, alt: string) => '\n\n```course-figure\n' + JSON.stringify({ path, alt }) + '\n```\n\n'
    await library.save(course.id, document.path, '# AVL left rotation\n\nRead the original plot first.'
      + figure('附件/可视化/original.png', 'Original figure') + 'Explore the model.'
      + figure('附件/可视化/generated.svg', 'Generated SVG')
      + figure('附件/可视化/slope.html', 'Course slope demo')
      + figure('附件/可视化/missing.png', 'Missing source plot') + 'Resume the lesson.', document.version)
    const learning = await library.session(course.id, 'learning')
    await scaffold.ctx.sessionController.selectModel({
      sessionId: learning.sessionId,
      provider: 'studio-prompt-test',
      model: 'studio-model',
    })
    const before = adapter.requests.length
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).click()
      await page.getByRole('heading', { name: 'AVL left rotation', exact: true }).waitFor()
      const lesson = page.locator('article[data-course-document]')
      await expect.poll(() => lesson.getByRole('img', { name: 'Original figure' }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
      await lesson.getByText(/Missing source plot/u).waitFor()
      const figurePixel = await lesson.getByRole('img', { name: 'Generated SVG' }).evaluate(async (image: HTMLImageElement) => {
        await image.decode()
        const context = window.document.createElement('canvas').getContext('2d')!
        context.drawImage(image, 0, 0)
        return Array.from(context.getImageData(5, 5, 1, 1).data)
      })
      expect(figurePixel).toEqual([0, 0, 255, 255])
      await lesson.frameLocator('iframe[title="Course slope demo"]').locator('#value').waitFor()
      const order = await lesson.locator('p, figcaption, iframe').evaluateAll(nodes => nodes.map(node => node.textContent?.trim() || node.getAttribute('title')))
      expect(order.indexOf('Read the original plot first.')).toBeLessThan(order.indexOf('Original figure'))
      expect(order.indexOf('Original figure')).toBeLessThan(order.indexOf('Explore the model.'))
      await page.getByRole('button', { name: 'Open learning assistant', exact: true }).click()
      await page.locator('[contenteditable="true"]:visible').last().fill(avlQuestion)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
      await page.getByText('Both demonstrations finish in the reply.', { exact: true }).waitFor()

      const display = page.locator('figure').filter({ hasText: 'AVL 左旋' })
      const slopeFrame = page.locator('iframe[title="Slope demo"]')
      const slope = page.frameLocator('iframe[title="Slope demo"]')
      await slope.getByRole('slider').waitFor()
      const fitInConversation = async () => {
        await expect.poll(async () => {
          const fits = await slopeFrame.evaluate((frame: HTMLIFrameElement) => {
            const box = frame.getBoundingClientRect()
            const holder = frame.parentElement!.getBoundingClientRect()
            const scroller = frame.closest<HTMLElement>('[data-conversation-scroll]')!
            return frame.clientWidth >= 740 && frame.clientHeight > 520 && box.width <= holder.width + 1
              && box.height < scroller.clientHeight && box.bottom <= holder.bottom + 1 && box.width < frame.clientWidth
          })
          const noScroll = await slope.locator('main').evaluate(() => {
            const { scrollWidth, scrollHeight, clientWidth, clientHeight } = window.document.scrollingElement!
            return scrollWidth <= clientWidth && scrollHeight <= clientHeight
          })
          return fits && noScroll
        }).toBe(true)
      }
      await fitInConversation()
      const isolated = await slope.locator('body').evaluate(async () => {
        let denied = false
        try { void window.parent.document } catch { denied = true }
        const fetched = await fetch('/api/better-learning/courses').then(() => true, () => false)
        return { denied, fetched }
      })
      expect(isolated).toEqual({ denied: true, fetched: false })
      await expect.poll(() => slope.locator('#value').textContent()).toBe('1.0')
      const beforeSlope = await slope.locator('#line').getAttribute('y2')
      await slope.getByRole('slider').press('Home')
      await expect.poll(() => slope.locator('#value').textContent()).toBe('-2.0')
      expect(await slope.locator('#line').getAttribute('y2')).not.toBe(beforeSlope)
      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: viewport.width - 100, height: viewport.height - 120 })
      await fitInConversation()
      expect(await slope.locator('#value').textContent()).toBe('-2.0')
      await page.setViewportSize(viewport)
      await fitInConversation()
      const positions = await page.locator('[data-conversation-scroll]').last().locator('p, figcaption').evaluateAll(nodes => nodes.map(node => node.textContent?.trim()))
      const answer = positions.indexOf('35 大于 30、小于 40，所以它转到 30 的右侧。')
      const avl = positions.indexOf('AVL 左旋')
      const explanation = positions.indexOf('Compare that discrete change to a continuous slope.')
      const demo = positions.indexOf('Slope demo')
      expect(answer).toBeGreaterThanOrEqual(0)
      expect(answer).toBeLessThan(avl)
      expect(avl).toBeLessThan(explanation)
      expect(explanation).toBeLessThan(demo)
      expect(demo).toBeLessThan(positions.indexOf('Both demonstrations finish in the reply.'))
      const readFrame = (label: string) => display.getByRole('img', { name: label, exact: true }).evaluate(async (image: HTMLImageElement) => {
        await image.decode()
        const svg = new DOMParser().parseFromString(await (await fetch(image.currentSrc)).text(), 'image/svg+xml')
        const canvas = window.document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        return {
          edges: Array.from(svg.querySelectorAll('#connection-layer line'), line => line.id).sort(),
          pixels: [[76, 38], [176, 38], [155, 151]].map(([x, y]) => Array.from(context.getImageData(x!, y!, 1, 1).data)),
        }
      })
      const initial = await readFrame(avlLabels[0])
      expect(initial.edges).toEqual(['edge-30-40', 'edge-40-35', 'edge-40-50'])
      expect(initial.pixels.slice(0, 2)).toEqual([[219, 234, 254, 255], [255, 255, 255, 255]])

      const previous = display.getByRole('button', { name: 'Previous step', exact: true })
      const next = display.getByRole('button', { name: 'Next step', exact: true })
      expect(await display.getByRole('slider').count()).toBe(0)
      expect(await previous.isDisabled()).toBe(true)
      expect(await previous.locator('svg').count()).toBe(1)
      expect(await next.locator('svg').count()).toBe(1)
      await display.getByText('Step 1 / 3', { exact: true }).waitFor()
      const first = display.getByRole('img', { name: avlLabels[0] })
      const stableGeometry = () => display.evaluate((element) => {
        const image = element.querySelector<HTMLImageElement>('img[alt]:not([aria-hidden])')!
        const label = element.querySelector('[aria-live="polite"]')!
        const card = element.getBoundingClientRect()
        return { imageHeight: image.getBoundingClientRect().height, labelTop: label.getBoundingClientRect().top - card.top }
      })
      const startGeometry = await stableGeometry()
      let releaseFrame!: () => void
      const delay = new Promise<void>((resolve) => { releaseFrame = resolve })
      await page.route('**/api/better-learning/study-media?*', async (route) => {
        await delay
        await route.continue()
      }, { times: 1 })
      try {
        await next.click()
        await display.locator('[data-pending-frame="true"]').waitFor({ state: 'attached' })
        expect(await first.isVisible()).toBe(true)
        expect(await first.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
        expect(await stableGeometry()).toEqual(startGeometry)
      } finally {
        releaseFrame()
      }
      await display.getByText('Step 2 / 3', { exact: true }).waitFor()
      expect(await stableGeometry()).toEqual(startGeometry)
      const preview = await readFrame(avlLabels[1])
      expect(preview.edges).toEqual(initial.edges)
      expect(preview.pixels[2]).toEqual([245, 158, 11, 255])

      await next.press('Enter')
      const final = await readFrame(avlLabels[2])
      expect(await next.isDisabled()).toBe(true)
      expect(final.edges).toEqual(['edge-30-35', 'edge-40-30', 'edge-40-50'])
      expect(final.pixels.slice(0, 2)).toEqual([[255, 255, 255, 255], [219, 234, 254, 255]])
      await previous.click()
      expect(await readFrame(avlLabels[1])).toEqual(preview)
      await previous.click()
      expect(await readFrame(avlLabels[0])).toEqual(initial)
      expect(await previous.isDisabled()).toBe(true)

      const loadedSkill = adapter.requests.slice(before).flatMap(request => request.messages)
        .filter(message => message.role === 'tool')
        .flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : []))
        .find(text => text.includes('<skill_content name="study-explain">'))
      expect(loadedSkill).toContain('35 改接为 30 的右孩子')
    } finally {
      await browser.close()
    }
  })

  it('uses one contextual course browser, switches courses from its foot and returns home from plugins', async () => {
    const first = await library.create('Navigation course A')
    const second = await library.create('Navigation course B')
    await library.createFile(second.id, '学习文档/01-Intro.md', false)
    const intro = await library.read(second.id, '学习文档/01-Intro.md')
    await library.save(second.id, intro.path, '# ' + second.name, intro.version)
    await library.createFile(first.id, '笔记/filename-only.md', false)
    const content = await library.read(first.id, '笔记/filename-only.md')
    await library.save(
      first.id,
      content.path,
      '# Topic\n\nA content-only needle for unified search.\n',
      content.version,
    )
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => {
        Reflect.set(globalThis, '__BLS_STUDIO__', true)
      })
      await page.goto(scaffold.authenticatedUrl)
      const rail = page.getByRole('navigation', { name: 'Quick navigation', exact: true })
      await rail.getByRole('button', { name: 'Home · Course generation', exact: true }).waitFor()
      const railGeometry = async () =>
        rail.getByRole('button').evaluateAll(buttons =>
          buttons.map((button) => {
            const r = button.getBoundingClientRect()
            return { label: button.getAttribute('aria-label'), x: r.x, y: r.y, width: r.width, height: r.height }
          }),
        )
      const initialRail = await railGeometry()
      const search = page.getByRole('button', { name: 'Search and filter', exact: true })
      expect(await search.count()).toBe(1)
      expect(await page.getByRole('button', { name: 'Generate a new course', exact: true }).count()).toBe(1)
      expect(await page.getByRole('button', { name: 'Generate course', exact: true }).count()).toBe(0)
      expect(await page.getByRole('textbox', { name: 'Search courses', exact: true }).count()).toBe(0)
      await search.click()
      await page.getByRole('searchbox', { name: 'Search courses', exact: true }).fill(first.name)
      expect(await page.getByRole('button', { name: second.name, exact: true }).count()).toBe(0)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: first.name, exact: true }).click()
      const files = page.getByRole('navigation', { name: 'Course files', exact: true })
      await files.getByRole('button', { name: 'filename-only.md', exact: true }).waitFor()
      expect(await files.getByRole('button', { name: '课程首页.md', exact: true }).count()).toBe(0)
      expect(await files.getByRole('button', { name: '_工作区', exact: true }).count()).toBe(0)
      expect(await files.count()).toBe(1)
      const tools = page.getByRole('toolbar', { name: 'Reading tools', exact: true })
      expect(await tools.getByRole('button', { name: 'Outline', exact: true }).count()).toBe(1)
      expect(await tools.getByRole('button', { name: 'Backlinks', exact: true }).count()).toBe(1)
      expect(await page.getByRole('button', { name: 'File graph', exact: true }).count()).toBe(1)
      expect(await page.getByRole('button', { name: 'Properties', exact: true }).count()).toBe(0)
      await files.getByRole('button', { name: 'Collapse all folders', exact: true }).click()
      expect(await files.getByRole('button', { name: 'filename-only.md', exact: true }).count()).toBe(0)
      await files.getByRole('button', { name: '笔记', exact: true }).click()
      await files.getByRole('button', { name: 'filename-only.md', exact: true }).waitFor()
      await files.getByRole('button', { name: 'Expand all folders', exact: true }).click()
      await files.getByRole('button', { name: 'New folder', exact: true }).click()
      const folderDialog = page.getByRole('dialog', { name: 'New folder', exact: true })
      await folderDialog.getByRole('textbox', { name: 'Course-relative path', exact: true }).fill('学习文档/2026/10')
      await folderDialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await files.getByRole('button', { name: 'Expand all folders', exact: true }).click()
      await files.getByRole('button', { name: '10', exact: true }).waitFor()
      await files.getByRole('button', { name: 'New document', exact: true }).click()
      const fileDialog = page.getByRole('dialog', { name: 'New document', exact: true })
      await fileDialog
        .getByRole('textbox', { name: 'Course-relative path', exact: true })
        .fill('学习文档/2026/10/练习.md')
      await fileDialog.getByRole('button', { name: 'Confirm', exact: true }).click()
      await files.getByRole('button', { name: '练习.md', exact: true }).waitFor()
      await files.getByRole('button', { name: '2026', exact: true }).click()
      expect(await files.getByRole('button', { name: '练习.md', exact: true }).count()).toBe(0)
      await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
      await page.getByRole('button', { name: 'Open sidebar', exact: true }).click()
      expect(await files.getByRole('treeitem', { name: '2026', exact: true }).getAttribute('aria-expanded')).toBe(
        'false',
      )
      await files.getByRole('button', { name: 'Expand all folders', exact: true }).click()
      await files.getByRole('button', { name: 'filename-only.md', exact: true }).click()
      expect(await railGeometry()).toEqual(initialRail)
      expect(await page.getByRole('button', { name: 'Course generation', exact: true }).count()).toBe(0)
      await search.click()
      const field = page.getByRole('searchbox', { name: 'Search file names and content', exact: true })
      await field.fill('filename-only')
      await files.getByRole('button', { name: '笔记/filename-only.md', exact: true }).waitFor()
      await field.fill('content-only needle')
      await files.getByRole('button').filter({ hasText: 'A content-only needle' }).waitFor()
      expect(await field.count()).toBe(1)
      await page.keyboard.press('Escape')
      await files.getByRole('button', { name: 'filename-only.md', exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Rename and update links', exact: true }).click()
      const rename = page.getByRole('dialog', { name: 'Rename and update links', exact: true })
      await rename.getByRole('textbox', { name: 'Course-relative path', exact: true }).fill('笔记/renamed.md')
      await rename.getByRole('button', { name: 'Preview changes', exact: true }).click()
      await rename.getByRole('button', { name: 'Confirm', exact: true }).click()
      await files.getByRole('button', { name: 'renamed.md', exact: true }).waitFor()
      await files.getByRole('button', { name: 'renamed.md', exact: true }).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Move to trash', exact: true }).click()
      await page
        .getByRole('dialog', { name: 'Move to trash', exact: true })
        .getByRole('button', { name: 'Confirm', exact: true })
        .click()
      await files.getByRole('button', { name: 'renamed.md', exact: true }).waitFor({ state: 'detached' })
      await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
      expect(await railGeometry()).toEqual(initialRail)
      const expand = page.getByRole('button', { name: 'Open sidebar', exact: true })
      expect(await rail.locator('button[aria-label="Open sidebar"]').count()).toBe(0)
      await expand.click()
      await files.waitFor()
      expect(
        await page
          .locator('[data-studio-navigation]')
          .getByRole('navigation', { name: 'Course files', exact: true })
          .count(),
      ).toBe(1)
      expect(await rail.getByRole('button', { name: 'Course reading', exact: true }).getAttribute('aria-current')).toBe(
        'page',
      )
      const switcher = files.getByRole('button', { name: 'Switch course', exact: true })
      await switcher.click()
      await page.getByRole('menuitem', { name: second.name, exact: true }).waitFor()
      await page.keyboard.press('Escape')
      expect(await switcher.getAttribute('aria-expanded')).toBe('false')
      await switcher.click()
      await page.getByRole('menuitem', { name: second.name, exact: true }).click()
      await page.getByRole('heading', { name: second.name, exact: true }).waitFor()
      const before = (await library.list()).length
      await rail.getByRole('button', { name: 'Home · Course generation', exact: true }).click()
      await page.getByRole('navigation', { name: 'Courses', exact: true }).waitFor()
      await page.locator('[contenteditable="true"]:visible').last().waitFor()
      expect(await page.getByRole('button', { name: 'Choose workspace', exact: true }).count()).toBe(0)
      expect(await page.getByText('better-learning', { exact: true }).count()).toBe(0)
      await rail.getByRole('button', { name: 'Settings', exact: true }).click()
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
      await settings.waitFor()
      expect(await settings.getByText('Agent presets', { exact: true }).count()).toBe(0)
      expect(await settings.getByText('Account', { exact: true }).count()).toBe(0)
      await page.keyboard.press('Escape')
      expect(await files.count()).toBe(0)
      expect((await library.list()).length).toBe(before)
      expect((await library.list()).find(course => course.id === second.id)?.generationSessionId).toBeDefined()
      await rail.getByRole('button', { name: 'Plugins', exact: true }).click()
      expect(await railGeometry()).toEqual(initialRail)
      await rail.getByRole('button', { name: 'Home · Course generation', exact: true }).click()
      await page.getByRole('navigation', { name: 'Courses', exact: true }).waitFor()
      await rail.getByRole('button', { name: 'Course reading', exact: true }).click()
      await page.getByRole('heading', { name: second.name, exact: true }).waitFor()
      expect((await library.list()).length).toBe(before)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      expect(
        await page.locator('[data-studio-mode]').evaluate(element => getComputedStyle(element).animationName),
      ).toBe('none')
    } finally {
      await browser.close()
    }
  })
  it('persists hidden tutor reasoning and replaces it with dots before streamed text', async () => {
    const course = await library.create('Tutor thinking regression')
    await library.createFile(course.id, '学习文档/01-Thinking.md', false)
    const lesson = await library.read(course.id, '学习文档/01-Thinking.md')
    await library.save(course.id, lesson.path, '# Tutor thinking regression', lesson.version)
    const { sessionId } = await library.session(course.id, 'learning')
    await scaffold.ctx.sessionController.selectModel({ sessionId, provider: 'studio-prompt-test', model: 'studio-model' })
    let releaseReasoning!: () => void
    let releaseReply!: () => void
    adapter.tutorGates = {
      reasoning: new Promise((resolve) => { releaseReasoning = resolve }),
      reply: new Promise((resolve) => { releaseReply = resolve }),
    }
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => Reflect.set(globalThis, '__BLS_STUDIO__', true))
      await page.goto(scaffold.authenticatedUrl)
      const settings = () => page.getByRole('button', { name: 'Settings', exact: true }).click()
      const toggle = page.getByRole('switch', { name: 'Hide learning assistant reasoning', exact: true })
      await settings()
      await toggle.waitFor()
      expect(await toggle.getAttribute('aria-checked')).toBe('false')
      await toggle.click()
      await page.reload()
      await settings()
      await toggle.waitFor()
      expect(await toggle.getAttribute('aria-checked')).toBe('true')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: course.name, exact: true }).click()
      await page.getByRole('heading', { name: course.name, exact: true }).waitFor()
      await page.getByRole('button', { name: 'Open learning assistant', exact: true }).click()
      const tutor = page.getByRole('complementary', { name: 'Course right sidebar', exact: true })
      await tutor.locator('[contenteditable="true"]:visible').last().fill('Tutor breathing regression')
      await tutor.getByRole('button', { name: 'Send message', exact: true }).click()
      const dots = tutor.getByRole('status', { name: 'Thinking', exact: true })
      await dots.waitFor()
      expect(await dots.locator('span').count()).toBe(3)
      expect(await dots.locator('span').first().evaluate(element => getComputedStyle(element).animationName)).not.toBe('none')
      expect(await tutor.getByText('Tutor private reasoning fixture.').count()).toBe(0)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      expect(await dots.locator('span').first().evaluate(element => getComputedStyle(element).animationName)).toBe('none')

      releaseReasoning()
      await tutor.getByText('First streamed sentence.', { exact: true }).waitFor()
      await dots.waitFor({ state: 'detached' })
      expect(await tutor.getByText(/The answer is complete/u).count()).toBe(0)
      releaseReply()
      await tutor.getByText('First streamed sentence. The answer is complete.', { exact: true }).waitFor()
      expect(await tutor.getByText('Tutor private reasoning fixture.').count()).toBe(0)
    } finally {
      releaseReasoning()
      releaseReply()
      adapter.tutorGates = undefined
      await browser.close()
    }
  })

  it('keeps the composer at the viewport floor while reasoning expands and scrolling changes', async () => {
    const course = await library.create('Composer expansion regression')
    const { sessionId } = await library.session(course.id, 'generation')
    await scaffold.ctx.sessionController.selectModel({
      sessionId,
      provider: 'studio-prompt-test',
      model: 'studio-model',
    })
    const resolved = await scaffold.ctx.sessionController.resolveAgent(sessionId)
    if ('error' in resolved) throw new Error('No generation Agent')
    resolved.agent.followup(
      createUserMessage({
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Composer expansion regression' }],
      }),
    )
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => {
        Reflect.set(globalThis, '__BLS_STUDIO__', true)
      })
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).first().click()
      await page.getByRole('button', { name: 'Home · Course generation', exact: true }).click()
      await page.getByText('Studio model request accepted.', { exact: true }).waitFor()
      const composer = page.locator('[data-composer-seat]')
      const scroller = page.locator('[data-conversation-scroll]')
      const geometry = async () =>
        composer.evaluate((element) => {
          const scroller = element.closest('[data-conversation-content]')?.querySelector('[data-conversation-scroll]')
          if (scroller === null || scroller === undefined) throw new Error('No scroller')
          const seat = element.getBoundingClientRect(),
            port = element.closest('[data-conversation-content]')!.getBoundingClientRect()
          return {
            bottom: seat.bottom,
            floor: port.bottom,
            top: seat.top,
            height: seat.height,
            scrollTop: scroller.scrollTop,
            scrollHeight: scroller.scrollHeight,
          }
        })
      const initial = await geometry()
      const process = page.locator('[data-turn-process]')
      if ((await process.count()) && (await process.getAttribute('aria-expanded')) === 'false') await process.click()
      for (let index = 0; index < 4; index++) {
        const group = page.locator('[data-process-activity][aria-expanded="false"]:visible').first()
        if ((await group.count()) === 0) break
        await group.click()
      }
      const reasoning = page.locator('[data-variant="think"] [data-disclosure-row]').first()
      await reasoning.waitFor()
      if ((await reasoning.getAttribute('aria-expanded')) === 'false') await reasoning.click()
      expect(await reasoning.getAttribute('aria-expanded')).toBe('true')
      await page.waitForTimeout(450)
      const expanded = await geometry()
      expect(expanded.scrollHeight, JSON.stringify(expanded)).toBeGreaterThan(2000)
      expect(Math.abs(expanded.bottom - expanded.floor), JSON.stringify({ initial, expanded })).toBeLessThan(2)
      await scroller.evaluate((element) => {
        element.scrollTop = element.scrollHeight / 2
      })
      await page.waitForTimeout(100)
      const middle = await geometry()
      expect(Math.abs(middle.bottom - middle.floor), JSON.stringify(middle)).toBeLessThan(2)
    } finally {
      adapter.release?.()
      adapter.release = undefined
      await resolved.agent.whenIdle()
      await browser.close()
    }
  })
  it('scrolls outline, inline and history jumps from the current position without replacing the document', async () => {
    const course = await library.create('Smooth reading')
    const path = '学习文档/01-Scroll.md'
    await library.createFile(course.id, path, false)
    const file = await library.read(course.id, path)
    const paragraphs = Array.from({ length: 35 }, (_, index) => `Paragraph ${index}: reading content.`).join('\n\n')
    const source =
      '# Smooth document\n\n## 目标与入口\n\nOrdinary entry content.\n\n## Start\n\n' +
      paragraphs +
      '\n\n## Middle\n\n' +
      paragraphs +
      '\n\n## Last\n\n[Jump to start](#Start)\n'
    await library.save(course.id, path, source, file.version)
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => {
        Reflect.set(globalThis, '__BLS_STUDIO__', true)
      })
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).first().click()
      await page.getByRole('heading', { name: 'Smooth document', exact: true }).waitFor()
      const reader = page.locator('article[data-course-document]').first()
      expect(await reader.locator('[data-learning-section="goals"]').count()).toBe(0)
      await reader.evaluate((element) => {
        element.dataset.retainedReader = 'yes'
      })
      const middle = await reader.evaluate((element) => {
        const heading = Array.from(element.querySelectorAll('h2')).find(node => node.textContent === 'Middle')!
        return element.scrollTop + heading.getBoundingClientRect().top - element.getBoundingClientRect().top
      })
      const trace = async (): Promise<void> => {
        await reader.evaluate((element) => {
          const values: number[] = []
          Reflect.set(globalThis, '__BLS_SCROLL_TRACE__', values)
          const until = performance.now() + 1800
          const sample = (): void => {
            values.push(element.scrollTop)
            if (performance.now() < until && element.isConnected) requestAnimationFrame(sample)
          }
          sample()
        })
      }
      const settled = async (title: string): Promise<void> => {
        await page.waitForFunction((title) => {
          const heading = Array.from(document.querySelectorAll('article h2')).find(node => node.textContent === title)
          return (
            heading !== undefined &&
            Math.abs(heading.getBoundingClientRect().top - heading.closest('article')!.getBoundingClientRect().top) < 1
          )
        }, title)
        expect(await page.locator('article[data-retained-reader="yes"]').count()).toBe(1)
      }
      const panel = page.getByRole('complementary', { name: 'Course right sidebar', exact: true })
      await reader.evaluate((element, top) => {
        element.scrollTo({ top, behavior: 'instant' })
      }, middle + 100)
      const start = await reader.evaluate(element => element.scrollTop)
      await trace()
      await panel.getByRole('button', { name: 'Last', exact: true }).click()
      await settled('Last')
      const end = await reader.evaluate(element => element.scrollTop)
      const down = await page.evaluate(() => Reflect.get(globalThis, '__BLS_SCROLL_TRACE__') as number[])
      expect(Math.min(...down)).toBeGreaterThanOrEqual(start - 2)
      expect(down.some(value => value > start + 2 && value < end - 2)).toBe(true)
      await trace()
      await reader.getByRole('button', { name: 'Jump to start', exact: true }).click()
      await settled('Start')
      const upEnd = await reader.evaluate(element => element.scrollTop)
      const up = await page.evaluate(() => Reflect.get(globalThis, '__BLS_SCROLL_TRACE__') as number[])
      expect(Math.min(...up)).toBeGreaterThanOrEqual(upEnd - 2)
      expect(up.some(value => value > upEnd + 2 && value < end - 2)).toBe(true)
      await page.getByRole('button', { name: 'Back', exact: true }).click()
      await settled('Last')
      await reader.evaluate((element, top) => {
        element.scrollTo({ top, behavior: 'instant' })
      }, middle)
      await panel.getByRole('button', { name: 'Last', exact: true }).click()
      await settled('Last')
    } finally {
      await browser.close()
    }
  })
  it('opens tutor course citations in the reader with paths, headings, line numbers and folded answers', async () => {
    const course = await library.create('Citation navigation')
    const firstPath = '学习文档/01-Studied.md',
      secondPath = '学习文档/02-Linked.md'
    for (const path of [firstPath, secondPath]) await library.createFile(course.id, path, false)
    const first = await library.read(course.id, firstPath),
      second = await library.read(course.id, secondPath)
    const text =
      '# Linked lesson\n\n## Target heading\n\n<details><summary>Answers</summary>\n\nAnswer source.\n\n</details>\n'
    await library.save(course.id, firstPath, '# Studied lesson\n\nOriginal content.', first.version)
    await library.save(course.id, secondPath, text, second.version)
    const learning = await library.session(course.id, 'learning')
    await scaffold.ctx.sessionController.selectModel({
      sessionId: learning.sessionId,
      provider: 'studio-prompt-test',
      model: 'studio-model',
    })
    const resolved = await scaffold.ctx.sessionController.resolveAgent(learning.sessionId)
    if ('error' in resolved) throw new Error('Missing tutor agent')
    const cwd = resolved.agent.session.header.cwd
    if (cwd === undefined) throw new Error('Missing tutor workspace')
    const absolute = join(cwd, secondPath)
    adapter.citationReply = `[Relative](02-Linked.md) [Absolute](<${absolute.replaceAll('\\', '/')}> ) [File URL](${pathToFileURL(absolute).href}) [Heading](学习文档/02-Linked.md#Target%20heading) [Line](学习文档/02-Linked.md#L7) [Missing](missing.md)`
    resolved.agent.followup(
      createUserMessage({ content: [{ type: 'text', text: 'Course citation regression' }], source: { kind: 'user' } }),
    )
    await resolved.agent.whenIdle()
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript(() => {
        Reflect.set(globalThis, '__BLS_STUDIO__', true)
      })
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: course.name, exact: true }).first().click()
      await page.getByRole('heading', { name: 'Studied lesson', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Open learning assistant', exact: true }).click()
      const tutor = page.getByRole('complementary', { name: 'Course right sidebar', exact: true })
      for (const name of ['Relative', 'Absolute', 'File URL']) {
        await tutor.getByRole('button', { name, exact: true }).click()
        await page.getByRole('heading', { name: 'Linked lesson', exact: true }).waitFor()
      }
      await tutor.getByRole('button', { name: 'Heading', exact: true }).click()
      await page.waitForFunction(() => {
        const heading = Array.from(document.querySelectorAll('article h2')).find(
          node => node.textContent === 'Target heading',
        )
        return (
          heading !== undefined &&
          Math.abs(heading.getBoundingClientRect().top - heading.closest('article')!.getBoundingClientRect().top) < 1
        )
      })
      await tutor.getByRole('button', { name: 'Line', exact: true }).click()
      await page.waitForFunction(
        () => document.querySelector('button[aria-controls][aria-expanded="true"]')?.textContent === 'Answers',
      )
      expect(await page.locator('article').innerText()).not.toContain('<details>')
      await tutor.getByRole('button', { name: 'Missing', exact: true }).click()
      await page
        .getByText('The referenced file was not found in this course. Check its path.', { exact: true })
        .waitFor()
      expect((await library.read(course.id, secondPath)).text).toBe(text)
    } finally {
      adapter.citationReply = undefined
      await browser.close()
    }
  })
  it('automatically imports a dropped free-layout folder, aligns outline headings and persists Markdown styling', async () => {
    const source = join(scaffold.harnessHome, 'Imported layout')
    await mkdir(join(source, '讲义/任意层级'), { recursive: true })
    const sourceFile = join(source, '讲义/任意层级/Free.md')
    const markdown =
      '# First section\n\nIntro.\n\n## Middle section\n\n' +
      Array.from({ length: 35 }, (_, index) => 'Paragraph ' + String(index) + ': learning material.').join('\n\n') +
      '\n\n## Last section\n\nDone.\n'
    await writeFile(sourceFile, markdown)
    await writeFile(join(source, 'data.csv'), 'a,b\n1,2\n')
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.addInitScript((source) => {
        Reflect.set(globalThis, '__BLS_STUDIO__', true)
        Reflect.set(globalThis, '__DSH_HOST_PATHS__', { pathFor: () => source })
      }, source)
      await page.goto(scaffold.authenticatedUrl)
      await page.getByRole('button', { name: 'Course A', exact: true }).click()
      await page.getByRole('button', { name: 'Switch course', exact: true }).click()
      const importEntry = page.getByRole('menuitem', { name: 'Import course', exact: true })
      await importEntry.waitFor()
      await page.getByRole('separator').last().waitFor()
      await importEntry.click()
      const dialog = page.getByRole('dialog', { name: 'Import course', exact: true })
      expect(await dialog.getByRole('button').count()).toBe(1)
      await dialog.locator('[aria-busy]').evaluate((element) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([], 'Imported layout'))
        element.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
      })
      await page.getByRole('heading', { name: 'First section', exact: true }).waitFor()
      const tree = page.getByRole('tree', { name: 'Course files', exact: true })
      expect(await tree.getByRole('button', { name: '讲义', exact: true }).count()).toBe(1)
      expect(await tree.getByRole('button', { name: 'Free.md', exact: true }).count()).toBe(1)
      const imported = (await library.list()).find(course => course.name === 'Imported layout')
      expect(imported?.imported).toBe(true)
      if (imported === undefined) throw new Error('No imported course')
      expect((await library.read(imported.id, '讲义/任意层级/Free.md')).text).toBe(markdown)
      expect(await readFile(sourceFile, 'utf8')).toBe(markdown)
      const panel = page.getByRole('complementary', { name: 'Course right sidebar', exact: true })
      for (const title of ['Middle section', 'Last section', 'First section', 'Last section']) {
        await panel.getByRole('button', { name: title, exact: true }).click()
        await page.waitForFunction((title) => {
          const heading = Array.from(document.querySelectorAll('article h1,article h2')).find(
            node => node.textContent === title,
          )
          const reader = heading?.closest('article')
          return (
            heading !== undefined &&
            reader !== null &&
            reader !== undefined &&
            Math.abs(heading.getBoundingClientRect().top - reader.getBoundingClientRect().top) < 1
          )
        }, title)
      }
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const toggle = page.getByRole('switch', { name: 'Markdown styling', exact: true })
      await toggle.waitFor()
      expect(await toggle.getAttribute('aria-checked')).toBe('true')
      await toggle.click()
      expect(await page.locator('html').getAttribute('data-studio-markdown')).toBe('off')
      await page.reload()
      await page.waitForFunction(() => document.documentElement.dataset.studioMarkdown === 'off')
      await page.getByRole('button', { name: 'Imported layout', exact: true }).first().click()
      const heading = page.getByRole('heading', { name: 'First section', exact: true })
      await heading.waitFor()
      expect(await heading.evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize))).toBeLessThan(
        20,
      )
    } finally {
      await browser.close()
    }
  })
})
