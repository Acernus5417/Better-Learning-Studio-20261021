import { describe, expect, it } from 'vitest'
import { parseCourseDocument } from '@deepseek-ai/dsh-util-course-document'
import { editCoreCardLink, isCoreCardsFile, parseCoreCards } from '../src/client/course/core-cards.ts'
import { CARD_HEIGHT, CARD_WIDTH, cardEdgePath, createCardBodies, layOutCards, stepCardBodies } from '../src/client/course/core-card-layout.ts'

const path = '核心知识点.md'
const lesson = '学习文档/01-复习.md'
function parse(text: string) { return parseCoreCards({ path, text, version: 'test', document: parseCourseDocument(text) }, [lesson]) }

describe('core knowledge canvas', () => {
  it('reads canonical questions, answers and deduplicated cross-card connections', () => {
    const text = [
      '# 核心知识点', '<!-- BL-KP:BEGIN KP-01 -->', '## 积分', 'KP-01 ^KP-01', '### 检索提示', '面积如何估算？',
      '### 核对与纠错', '取极限。', '### 回补与应用入口', '[[学习文档/01-复习#^L-01|复习讲义]] · [[核心知识点#^KP-02|极限]]',
      '<!-- BL-KP:END KP-01 -->', '<!-- BL-KP:BEGIN KP-02 -->', '## 极限', 'KP-02 ^KP-02', '### 问题', '值如何逼近？',
      '### 答案', '差可以任意小，参见 [[核心知识点#^KP-01|积分]]。', '<!-- BL-KP:END KP-02 -->',
    ].join('\n\n')
    const result = parse(text)
    expect(result.cards).toMatchObject([
      { id: 'KP-01', title: '积分', question: '面积如何估算？', answer: '取极限。', lessons: [{ path: lesson, anchor: '^L-01', label: '复习讲义' }] },
      { id: 'KP-02', title: '极限', question: '值如何逼近？', answer: '差可以任意小，参见 积分。' },
    ])
    expect(result.edges).toEqual([{ from: 'KP-01', to: 'KP-02' }])
  })

  it('opens heading-only and legacy inline question formats in the named document', () => {
    expect(isCoreCardsFile('目录/核心知识点.md')).toBe(true)
    expect(isCoreCardsFile('核心知识点副本.md')).toBe(false)
    const first = parse('## 目标\n\n**问题：** 做什么？\n\n**答案：** 核对结论。').cards[0]
    expect(first).toMatchObject({ title: '目标', question: '做什么？', answer: '核对结论。' })
    expect(parse('## 名称\n\n这里是正文。').cards[0]).toMatchObject({ title: '名称', answer: '这里是正文。' })
  })

  it('shows edited confidence from the mastery snapshot and legacy metadata tables', () => {
    const original = '## 复习\n\n| 字段 | 内容 |\n| --- | --- |\n| 掌握度 / 置信度 | 未接触 / 低 |\n\n### 问题\n\n如何复习？'
    expect(parse(original).cards[0]?.review?.confidence).toBe('低')
    const edited = original + '\n\n### 掌握度快照\n\n- 当前等级：熟悉；**置信度：** 高。最近证据：自测通过。'
    expect(parse(edited).cards[0]?.review?.confidence).toBe('高')
  })

  it('staggers the rows and pushes a row of cards with bounded velocities', () => {
    const original = layOutCards(['a', 'b', 'c', 'd'])
    const pinned = original.get('b')!
    expect(CARD_WIDTH / CARD_HEIGHT).toBe(16 / 9)
    expect(original.get('d')?.x).toBe((original.get('b')?.x ?? 0) / 2)
    const bodies = createCardBodies(original)
    let moved = original
    for (let frame = 0; frame < 35; frame++) {
      const previous = moved.get('a')!
      moved = stepCardBodies(bodies, [], 1, { id: 'a', point: pinned })
      const present = moved.get('a')!
      expect(Math.hypot(present.x - previous.x, present.y - previous.y)).toBeLessThanOrEqual(26.01)
    }
    expect(moved.get('a')).toEqual(pinned)
    const points = [...moved.values()]
    for (const [index, point] of points.entries()) {
      for (const other of points.slice(index + 1)) {
        expect(Math.abs(point.x - other.x) >= CARD_WIDTH || Math.abs(point.y - other.y) >= CARD_HEIGHT).toBe(true)
      }
    }
    expect(cardEdgePath(moved.get('a')!, moved.get('b')!)).not.toEqual(cardEdgePath(original.get('a')!, original.get('b')!))
  })

  it('writes a deduplicated source-local link and keeps legacy identities stable', () => {
    const text = '## 甲\n\n**问题：** 一个问题？\n\n**答案：** 一个答案。\n\n## 乙\n\n**问题：** 另一个问题？\n\n**答案：** 另一个答案。'
    const file = { path, version: 'test', text, document: parseCourseDocument(text) }
    const before = parse(text)
    const edge = { from: before.cards[0]!.id, to: before.cards[1]!.id }
    const linked = editCoreCardLink(file, edge, true)!
    expect(linked.indexOf('<!-- studio-card-link:')).toBeLessThan(linked.indexOf('## 乙'))
    expect(parse(linked).edges).toEqual([edge])
    expect(parse(linked).cards.map(card => card.id)).toEqual(before.cards.map(card => card.id))
    const saved = { ...file, text: linked, document: parseCourseDocument(linked) }
    expect(editCoreCardLink(saved, edge, true)).toEqual(linked)
    const removed = editCoreCardLink(saved, { from: edge.to, to: edge.from }, false)!
    expect(removed).not.toContain('studio-card-link:')
    expect(parse(removed).edges).toEqual([])
  })

  it('hides a Markdown-provided curve and can restore it without deleting the authored link', () => {
    const link = '[[核心知识点#^KP-02|乙]]'
    const text = '## 甲\n\nKP-01 ^KP-01\n\n' + link + '\n\n## 乙\n\nKP-02 ^KP-02\n'
    const file = { path, version: 'test', text, document: parseCourseDocument(text) }
    const edge = { from: 'KP-01', to: 'KP-02' }
    const hidden = editCoreCardLink(file, edge, false)!
    expect(hidden).toContain(link)
    expect(hidden).toContain('studio-card-unlink:')
    expect(parse(hidden).edges).toEqual([])
    const restored = editCoreCardLink({ ...file, text: hidden, document: parseCourseDocument(hidden) }, edge, true)!
    expect(restored).not.toContain('studio-card-unlink:')
    expect(parse(restored).edges).toEqual([edge])
  })

  it('attracts linked cards without affecting unconnected distant cards', () => {
    const original = new Map([['a', { x: 0, y: 0 }], ['b', { x: 1000, y: 0 }], ['c', { x: 1700, y: 0 }]])
    const bodies = createCardBodies(original)
    for (let frame = 0; frame < 40; frame++) stepCardBodies(bodies, [{ from: 'a', to: 'b' }], 0.8)
    expect((bodies.get('b')?.x ?? 0) - (bodies.get('a')?.x ?? 0)).toBeLessThan(850)
    expect(bodies.get('c')?.x).toBe(1700)
  })
})
