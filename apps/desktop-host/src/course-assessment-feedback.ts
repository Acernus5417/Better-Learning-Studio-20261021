/** Prepare the only learner Markdown projection owned by assessment. */
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { CourseFileContent } from '@deepseek-ai/dsh-util-course-document'
import { replayAssessment } from './course-assessment-rules.ts'
import { AssessmentError, type AssessmentLedger, type PublicationRecord, type RoundRecord } from './course-assessment-store.ts'
import type { AssessmentCourse } from './course-assessment-source.ts'

export const ASSESSMENT_FEEDBACK_PATH = '课程文档/学习反馈.md'
const BEGIN = '<!-- BL-VERIFY:BEGIN -->'
const END = '<!-- BL-VERIFY:END -->'
const levels = ['未接触', '能听懂', '能复述', '能做题', '能应用', '能迁移']
const confidence = { low: '低', medium: '中', high: '高' } as const

function markerRange(file: CourseFileContent): { start: number; end: number } | undefined {
  const fences = file.document.nodes.filter(node => node.type === 'code')
  const markers = [...file.text.matchAll(/^<!-- BL-VERIFY:(BEGIN|END) -->\r?$/gmu)]
    .filter(item => !fences.some(node => node.start <= item.index && item.index < node.end))
  if (markers.length === 0) return undefined
  const [first, last] = markers
  if (markers.length !== 2 || first?.[1] !== 'BEGIN' || last?.[1] !== 'END')
    throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '反馈自动区标记重复或缺失，请先检查原文')
  return { start: first.index, end: last.index + last[0].trimEnd().length }
}

function text(value: string): string {
  return value.replace(/\s+/gu, ' ').replace(/[\\`*_\[\]<>]/gu, char => '\\' + char)
}

export function previewAssessmentFeedback(state: AssessmentLedger, course: AssessmentCourse, round: RoundRecord,
  file: CourseFileContent): PublicationRecord {
  if (round.phase !== 'frozen' && round.phase !== 'intervened')
    throw new AssessmentError('ASSESSMENT_PHASE', '冻结本轮证据后才能预览反馈')
  if (file.path !== ASSESSMENT_FEEDBACK_PATH) throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '反馈目标不匹配')
  const history = state.publications.findLast(item => item.status === 'published')
  const range = markerRange(file)
  if (range !== undefined && (history === undefined || file.text.slice(range.start, range.end) !== history.region))
    throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '反馈自动区来源不明或已被手动编辑，请保留原文并核对')
  if (range === undefined && history !== undefined)
    throw new AssessmentError('ASSESSMENT_FEEDBACK_CONFLICT', '已发布的反馈区不在当前文件中，请核对原件')
  const newline = file.text.includes('\r\n') ? '\r\n' : '\n'
  const items = { ...history?.items }
  const snapshots = new Map(course.sources.map(source => [source.id, source.basis]))
  const replay = replayAssessment(state, snapshots)
  const evidenceIds: string[] = []
  const assessed = new Set(state.evidence.filter(item => item.roundId === round.id).map(item => item.knowledgeId))
  for (const target of round.targets) {
    if (!assessed.has(target.id)) continue
    const current = replay.find(item => item.knowledgeId === target.id)
    const source = course.sources.find(item => item.id === target.id && item.basis === target.basis)
    if (source === undefined) throw new AssessmentError('ASSESSMENT_SCOPE_STALE', '有知识块已变化，请核对当前版本再发布反馈')
    const status = current === undefined ? '当前无可用证据，既有结论待复核' : current.reason
    const destination = posix.relative(posix.dirname(ASSESSMENT_FEEDBACK_PATH), source.path)
    const heading = source.title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').trim().replace(/\s+/gu, '-')
    const anchor = source.anchor.startsWith('^') ? source.anchor : heading
    const link = `[[${destination.replace(/\.md$/iu, '')}${anchor === '' ? '' : '#' + anchor}|查看知识块]]`
    const lines = [`### ${target.id} ${text(source.title)}`, '',
      `掌握度：${levels[current?.level ?? 0]} · 系统置信度：${confidence[current?.confidence ?? 'low']}`,
      `最近证据：${text(status)}`, `下一步：${text(current?.next ?? '用未见题重新取证')} · ${link}`]
    if (current !== undefined) lines.push(`更新日期：${current.date.slice(0, 10)}`)
    items[target.id] = lines.join(newline)
    if (current?.evidenceId !== undefined) evidenceIds.push(current.evidenceId)
  }
  const region = [BEGIN, '', ...Object.values(items).flatMap(item => [item, '']), END].join(newline)
  const markdown = range === undefined ? file.text + (file.text === '' || file.text.endsWith(newline) ? '' : newline)
    + newline + region + newline : file.text.slice(0, range.start) + region + file.text.slice(range.end)
  return { id: randomUUID(), roundId: round.id, path: file.path, version: file.version, markdown, region, items,
    evidenceIds: [...new Set(evidenceIds)], status: 'preview' }
}
