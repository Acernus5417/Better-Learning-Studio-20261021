/** Course-local assessment directory, conversation and knowledge map. */
import { useLayoutEffect, useMemo, useState } from 'react'
import { IconWorkspaceTreeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  COURSE_ASSESSMENT_DIRECTORY, type AssessmentCommandResult, type AssessmentPreparationReply, type CourseFile,
} from '@deepseek-ai/dsh-util-course-document'
import { assessmentChapters, assessmentSource, assessmentTarget } from './assessment-model.ts'
import { CourseFileTree } from './FileTree.tsx'
import { OutlineMindMap } from './OutlineMindMap.tsx'
import { courseAddress } from './resources.ts'
import { AssessmentFlow } from './AssessmentFlow.tsx'
import type { CourseSidebarProps, CourseWorkbenchProps } from './Workbench.tsx'
import css from './workbench.module.css'
import styles from './assessment.module.css'

const EMPTY_FILES: readonly CourseFile[] = []

function useAssessmentData(id: string, useResource: CourseWorkbenchProps['useResource']) {
  const overview = useResource<'coursework'>(courseAddress('overview', id))
  const files = overview.value?.files ?? EMPTY_FILES
  const path = useMemo(() => assessmentSource(files), [files])
  const knowledge = useResource<'coursework'>(courseAddress('read', id, path))
  const file = knowledge.value?.file
  const chapters = useMemo(() => file === undefined ? [] : assessmentChapters(file), [file])
  return { name: overview.value?.course?.name, file, files, chapters,
    error: knowledge.failure?.message ?? overview.failure?.message }
}

/** Show assessment files and the real structure of the selected course. */
export function AssessmentSidebar(props: CourseSidebarProps) {
  const { t, useStore, useResource, selectAssessment } = props
  const state = useStore(value => value)
  const { chapters, file, files, error } = useAssessmentData(state.selectedId, useResource)
  const [closed, setClosed] = useState<readonly string[]>([])
  const database = useResource<'coursework'>(courseAddress('assessment', state.selectedId)).value?.assessment
  const tree = useMemo(() => {
    if (state.selectedId === '') return []
    const folders: CourseFile[] = [{ path: COURSE_ASSESSMENT_DIRECTORY, directory: true, bytes: 0 }]
    const known = new Set([COURSE_ASSESSMENT_DIRECTORY])
    for (const chapter of chapters) {
      folders.push({ path: chapter.directory, directory: true, bytes: 0 })
      known.add(chapter.directory)
      for (const block of chapter.knowledge) {
        folders.push({ path: block.directory, directory: true, bytes: 0 })
        known.add(block.directory)
      }
    }
    const prefix = COURSE_ASSESSMENT_DIRECTORY + '/'
    return [...folders, ...files.filter(item => item.path.startsWith(prefix) && !known.has(item.path))]
  }, [chapters, files, state.selectedId])
  const chooseFile = (path: string): void => {
    if (file === undefined) return
    const registered = database?.questionFiles.find(item => item.path === path)?.knowledgeId
    for (const chapter of chapters) {
      const block = chapter.knowledge.find(item => registered === undefined ? path.startsWith(item.directory + '/') : item.id === registered)
      if (block !== undefined) {
        selectAssessment(assessmentTarget(state.selectedId, file, chapter, block, path))
        return
      }
    }
    props.actions.patch({ assessmentNotice: t('assessmentQuestionUnassigned') })
  }
  return <nav className={css.catalog} aria-label={t('assessmentFiles')}>
    <div className={css.catalogHeading}><span>{t('assessmentFiles')}</span></div>
    <CourseFileTree files={tree} selected={state.assessmentTarget?.questionPath ?? state.assessmentTarget?.directory ?? ''}
      label={t('assessmentFiles')} closed={closed} open={chooseFile}
      toggle={(path) => { setClosed(current => current.includes(path) ? current.filter(item => item !== path) : [...current, path]) }} />
    {error !== undefined && <p role="status" className={css.notice}>{error}</p>}
  </nav>
}

/** Mount the course's independent assessment Agent and its selected source context. */
export function AssessmentWorkbench(props: CourseWorkbenchProps & PropsRenderSlots<'course.assessment.conversation'>) {
  const { t, useStore, useResource } = props
  const state = useStore(value => value)
  const session = useResource<'coursechat'>(`dsh-resource://coursechat/session?session=${encodeURIComponent(state.assessmentSession ?? '')}`)
  const selected = state.assessmentTarget
  const resource = useResource<'coursework'>(courseAddress('assessment', state.selectedId))
  const assessment = resource.value?.assessment
  const active = assessment?.round?.attempt
  const answering = active !== undefined && active.status !== 'finished'
  return <main className={styles.main} aria-label={t('assessmentMode')}>
    <header className={styles.heading}>
      <div className={styles.title}>
        <h1>{t('assessmentMode')}</h1>
        {selected !== null && <p aria-label={t('assessmentSelection')}>
          <span>{selected.chapterTitle}</span> <span aria-hidden="true">›</span> <strong>{selected.knowledgeTitle}</strong>
          {selected.questionPath !== undefined && <><span aria-hidden="true"> › </span><span>{selected.questionPath.split('/').at(-1)}</span></>}
        </p>}
      </div>
      <button type="button" className={css.readerIcon} aria-label={t('assessmentMap')} aria-pressed={state.assessmentMapOpen}
        title={t('assessmentMap')} onClick={() => props.actions.patch({ assessmentMapOpen: !state.assessmentMapOpen })}>
        <IconWorkspaceTreeOutlineRegular size={16} />
      </button>
    </header>
    {state.assessmentNotice !== '' && <p className={css.notice} role="status">{state.assessmentNotice}</p>}
    {state.assessmentSession === null && state.assessmentNotice !== '' &&
      <button type="button" className={styles.retry} onClick={props.assess}>{t('assessmentRetry')}</button>}
    {resource.failure !== undefined && <p role="status" className={css.notice}>{resource.failure.message}</p>}
    <AssessmentFlow key={state.selectedId} view={assessment} selected={selected}
      candidates={state.assessmentCandidates} t={t} refresh={props.refresh}
      command={async (command, operationId, expectedRevision) => {
        const input = { id: state.selectedId, command, operationId, expectedRevision }
        if (command.kind !== 'prepare-questions') return props.request<AssessmentCommandResult>({ action: 'assessment-command', ...input })
        let disconnected = 0
        for (;;) {
          try {
            const reply = await props.request<AssessmentPreparationReply>({ action: 'assessment-prepare', ...input })
            if (!reply.pending) return reply.result
            disconnected = 0
          } catch (error) {
            if (!(error instanceof TypeError)) throw error
            if (++disconnected >= 4) throw new Error(t('assessmentPreparationDisconnected'))
          }
          await new Promise<void>((resolve) => { setTimeout(resolve, 1000) })
        }
      }}
      query={(query, knowledgeId, before) => props.request({ action: 'assessment-query', id: state.selectedId, query, knowledgeId, before })} />
    {!answering && <section className={css.studyBody} aria-label={t('assessmentChat')}>
      {session.value === undefined ? (
        <p className={styles.hint}>{session.failure?.message ?? (state.assessmentNotice === '' ? t('loading') : '')}</p>
      ) : <props.SessionProvider session={session.value.reference}>
        {props.renderSlot('course.assessment.conversation', {})}
      </props.SessionProvider>}
    </section>}
  </main>
}

type RightPanelProps = PropsRuntime<'rightbar.panel'> & Pick<CourseWorkbenchProps,
  'useStore' | 't' | 'presentRight' | 'selectAssessment'>

/** Put the card-based knowledge map in the shell's right panel. */
export function AssessmentRightPanel(props: RightPanelProps) {
  const { t, useStore, useResource, presentRight, canShow, selectAssessment } = props
  const state = useStore(value => value)
  const { name, file, chapters, error } = useAssessmentData(state.selectedId, useResource)
  const shown = state.assessmentMapOpen && state.selectedId !== ''
  useLayoutEffect(() => {
    presentRight(shown, shown && canShow)
    return () => presentRight(false, false)
  }, [presentRight, shown, canShow])
  const map = useMemo(() => {
    const targets = new Map(chapters.flatMap(chapter => chapter.knowledge.map(block => [block.start, { chapter, block }] as const)))
    const headings = chapters.flatMap(chapter => [{ text: chapter.title, start: chapter.start, end: chapter.end, depth: 2 },
      ...chapter.knowledge.map(block => ({ text: block.title, start: block.start, end: block.end, depth: 3 }))])
    return { targets, headings }
  }, [chapters])
  return <aside className={css.courseRight} data-course-right-open={shown || undefined} aria-hidden={!shown}
    aria-label={t('assessmentMap')} style={{ width: canShow ? props.width : Math.max(0, props.viewportWidth - 56) }}>
    <h2 className={styles.mapHeading}>{t('assessmentMap')}</h2>
    {shown && (error !== undefined || file === undefined || map.headings.length === 0 ? (
      <p className={styles.hint} role="status">{error ?? t('assessmentMapEmpty')}</p>
    ) : <OutlineMindMap title={name ?? t('courses')} headings={map.headings} focus={state.assessmentTarget?.start}
      label={t('assessmentMap')} selectable={start => map.targets.has(start)} fitWidth t={t}
      open={(start) => {
        const target = map.targets.get(start)
        if (target !== undefined) selectAssessment(assessmentTarget(state.selectedId, file, target.chapter, target.block))
      }} />)}
  </aside>
}
