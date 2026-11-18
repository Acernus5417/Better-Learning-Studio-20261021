export const STUDY_DISPLAY_TOOL = 'study_show'
export const STUDY_DISPLAY_RESULT = 'course-study-display-v1'
export const STUDY_VISUAL_FENCE = 'study-visual'
export const STUDY_VISUAL_ID = /^[a-z][a-z0-9-]{0,47}$/u
export const STUDY_PAGE_TYPE = 'text/html'

/** Controls supported by the study media tool and conversation renderer. */
export const STUDY_DISPLAY_CONTROLS = ['steps', 'choices', 'slider', 'playback'] as const
export const STUDY_SKILL_PROVIDER = 'studio-study-skills'

export const STUDY_MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
} as const

export type StudyMediaType = typeof STUDY_MEDIA_TYPES[keyof typeof STUDY_MEDIA_TYPES]

export interface StudyDisplay {
  readonly courseId: string
  readonly id?: string | undefined
  readonly page?: string | undefined
  readonly title?: string | undefined
  readonly frames: readonly { readonly asset: string; readonly label: string }[]
  readonly controls: typeof STUDY_DISPLAY_CONTROLS[number]
  readonly intervalMs: number
}

/** One published card and its placement within the answer. */
export interface PublishedStudyDisplay extends StudyDisplay {
  readonly resultSeq: number
  readonly referenceStep?: number | undefined
}

export type CourseStudyDisplays = Readonly<Record<string, readonly PublishedStudyDisplay[]>>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    courseStudyDisplays: CourseStudyDisplays
  }
}
