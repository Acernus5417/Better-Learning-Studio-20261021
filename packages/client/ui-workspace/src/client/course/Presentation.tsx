/** Persistent Studio Markdown presentation, shared by reading and both chats. */
import { useState } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import css from './workbench.module.css'

/**
 * Create a display preference whose successful writes persist before publication.
 * @param key - Persisted Studio setting key.
 * @param fallback - Default value for existing profiles.
 * @returns The accepted local preference and its explicit writer.
 */
export function createStudioDisplayPreference(key: string, fallback: boolean) {
  const stored = localStorage.getItem(key)
  const source = createSnapshotStore(stored === null ? fallback : stored === 'true')
  return {
    source,
    set: (value: boolean): void => {
      localStorage.setItem(key, String(value))
      source.set(value)
    },
  }
}
/** Read Studio's existing Markdown preference with its original default. */
export function createStudioMarkdownPreference() {
  return createStudioDisplayPreference('better-learning.markdown-styling', true)
}

/** Settings receive only the shared accepted fact and the write action. */
export interface StudioDisplayPreferenceInjected {
  readonly label: 'markdownBeauty' | 'hideTutorReasoning'
  readonly hooks: { readonly enabled: HostObservable<boolean> }
  readonly setEnabled: (value: boolean) => void
}
/**
 * Render the General Settings toggle without duplicating Markdown parsing.
 * @param props - Accepted styling preference, writer and localized label.
 * @returns A persisted on/off switch with a recoverable save error.
 */
export function StudioDisplayPreference({
  useEnabled, label, setEnabled, t,
}: InjectFace<StudioDisplayPreferenceInjected> & PropsLocale<'course'>) {
  const enabled = useEnabled(value => value)
  const [failed, setFailed] = useState(false)
  return (
    <div className={css.markdownSetting}>
      <div>
        <span>{t(label)}</span>
        {failed && <p role="alert">{t('displayPreferenceError')}</p>}
      </div>
      <Switch
        checked={enabled}
        label={t(label)}
        onChange={(value) => {
          setFailed(false)
          try {
            setEnabled(value)
          } catch {
            setFailed(true)
          }
        }}
      />
    </div>
  )
}
