import { describe, expect, it } from 'vitest'
import { parseCourseDocument } from '@deepseek-ai/dsh-util-course-document'
import { assessmentChapters, assessmentTarget } from '../src/client/course/assessment-model.ts'

describe('assessment course projection', () => {
  it('groups legacy anchored knowledge under numbered chapters, excluding summaries and the index', () => {
    const text = [
      '# 知识内容', '## 章节索引',
      '<a id="chapter-KC-001"></a>', '# 章节知识：第一章', '## 章节关系',
      '<a id="K-000001"></a>', '## 实部与虚部', '定义。', '## 本章小结',
      '<a id="chapter-KC-002"></a>', '# 章节知识：第二章',
      '<a id="K-000002"></a>', '## 导数', '定义。',
    ].join('\n\n')
    const file = { path: '课程文档/知识内容.md', text, version: 'v1', document: parseCourseDocument(text) }
    const chapters = assessmentChapters(file)
    expect(chapters).toMatchObject([
      { id: 'KC-001', title: '第一章', knowledge: [{ title: '实部与虚部', id: 'K-000001' }] },
      { id: 'KC-002', title: '第二章', knowledge: [{ title: '导数', id: 'K-000002' }] },
    ])
    const chapter = chapters[0]!
    const block = chapter.knowledge[0]!
    const target = assessmentTarget('test-course', file, chapter, block)
    expect(target.directory).toBe('测验反馈/第一章/实部与虚部')
    expect(target.sourcePath).toBe(file.path)
    expect(text.slice(target.start, target.end).trim()).toBe('## 实部与虚部\n\n定义。')
  })
})
