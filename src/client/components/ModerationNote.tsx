/**
 * Moderation pieces: the owner's "hidden" notice, the admin's required-note
 * form for hide/restore, and the admin's view of a claim's moderation log.
 *
 * Every user-visible string follows the UI language (issue #19), and the
 * copy lives here as { th, en } pairs so a node-env test can check both
 * languages without a browser.
 *
 * Why a note is required: a claim removed from the public statistics must
 * leave a reason another operator can read; the worker refuses the action
 * without one (400 invalid_note) and this form refuses to send it.
 *
 * Tags: ui, moderation, admin, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/ModerationPage.tsx, src/client/components/ClaimCard.tsx,
 *   src/client/pages/ClaimDetailPage.tsx, src/client/api.ts (adminHideClaim,
 *   adminRestoreClaim, adminClaimLog), migrations/0008_moderation_log.sql,
 *   tests/client/moderationCopy.test.tsx, src/client/dates.ts
 *   (formatDateTimeInstant — the log's timestamps are instants)
 */

import { useId, useState } from 'react'
import { useApp } from '../context'
import { formatDateTimeInstant } from '../dates'
import type { ModerationLogEntryDTO } from '../types'

export type Copy = { th: string; en: string }

export const NOTE_MAX_LENGTH = 200

/** The owner-facing notice: hidden from public statistics, still theirs. */
export const hiddenNoticeCopy: Copy = {
  th: 'ผู้ดูแลซ่อนเคลมนี้จากสถิติสาธารณะ — เคลมยังเป็นของคุณ แก้ไขหรือลบได้ตามปกติ',
  en: 'A moderator hid this claim from public statistics — it is still yours to edit or delete.',
}

/** Admin note form + log copy, keyed for the bilingual test. */
export const moderationCopy = {
  reasonLabel: { th: 'เหตุผล (จำเป็น)', en: 'Reason (required)' },
  reasonHint: { th: 'สั้น ๆ 1–200 ตัวอักษร เช่น สแปม หรือข้อมูลผิดพลาด', en: 'Short, 1–200 characters — e.g. spam or wrong data' },
  reasonPlaceholder: { th: 'ระบุเหตุผล', en: 'State the reason' },
  reasonInvalid: { th: 'กรุณากรอกเหตุผล 1–200 ตัวอักษร', en: 'Enter a reason of 1–200 characters' },
  confirm: { hide: { th: 'ยืนยันซ่อน', en: 'Confirm hide' }, restore: { th: 'ยืนยันกู้คืน', en: 'Confirm restore' } },
  cancel: { th: 'ยกเลิก', en: 'Cancel' },
  logTitle: { th: 'ประวัติการกลั่นกรอง', en: 'Moderation log' },
  logShow: { th: 'ดูประวัติ', en: 'History' },
  logHide: { th: 'ซ่อนประวัติ', en: 'Hide history' },
  logEmpty: { th: 'ยังไม่มีการดำเนินการ', en: 'No moderation actions yet' },
  logFailed: { th: 'โหลดประวัติไม่สำเร็จ', en: 'Could not load the history' },
  action: {
    hide: { th: 'ซ่อนจากสาธารณะ', en: 'Hid from public stats' },
    unhide: { th: 'กู้คืนเข้าสถิติ', en: 'Restored to public stats' },
  },
  by: { th: 'โดย', en: 'by' },
} satisfies Record<string, Copy | Record<string, Copy>>

/** True when the worker will accept the note (same rule: trimmed, 1-200). */
export function isValidNote(note: string): boolean {
  const length = note.trim().length
  return length >= 1 && length <= NOTE_MAX_LENGTH
}

/** Owner-facing notice for a hidden claim (card + detail page). */
export function HiddenNotice() {
  const { lang } = useApp()
  return (
    <span className="hidden-notice" role="status" lang={lang}>
      <span aria-hidden="true">⚠ </span>
      {lang === 'th' ? hiddenNoticeCopy.th : hiddenNoticeCopy.en}
    </span>
  )
}

/**
 * Inline note form: text input + confirm. Confirm is disabled until the note
 * is valid, so an empty note is never sent.
 */
export function ModerationNoteForm({
  action,
  busy,
  onSubmit,
  onCancel,
}: {
  action: 'hide' | 'restore'
  busy: boolean
  onSubmit: (note: string) => void
  onCancel: () => void
}) {
  const { lang } = useApp()
  const t = (c: Copy) => (lang === 'th' ? c.th : c.en)
  const inputId = useId()
  const [note, setNote] = useState('')
  const valid = isValidNote(note)
  const touched = note.trim().length > NOTE_MAX_LENGTH

  return (
    <form
      className="moderation-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid && !busy) onSubmit(note.trim())
      }}
    >
      <label className="field-label" htmlFor={inputId} lang={lang}>
        {t(moderationCopy.reasonLabel)}
      </label>
      <input
        id={inputId}
        className="text-input"
        type="text"
        value={note}
        maxLength={NOTE_MAX_LENGTH + 50}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t(moderationCopy.reasonPlaceholder)}
        aria-invalid={touched}
        autoComplete="off"
      />
      <span className="field-hint" lang={lang}>{t(moderationCopy.reasonHint)}</span>
      <div className="moderation-form-actions">
        <button className={action === 'hide' ? 'btn btn-danger btn-sm' : 'btn btn-primary btn-sm'} type="submit" disabled={!valid || busy} lang={lang}>
          {t(moderationCopy.confirm[action])}
        </button>
        <button className="btn btn-ghost btn-sm" type="button" onClick={onCancel} lang={lang}>
          {t(moderationCopy.cancel)}
        </button>
      </div>
    </form>
  )
}

/** A claim's moderation history, oldest first. Admin-only view. */
export function ModerationLogList({ entries }: { entries: ModerationLogEntryDTO[] }) {
  const { lang } = useApp()
  const t = (c: Copy) => (lang === 'th' ? c.th : c.en)
  if (entries.length === 0) return <p className="field-hint" lang={lang}>{t(moderationCopy.logEmpty)}</p>
  return (
    <ol className="moderation-log">
      {entries.map((entry) => (
        <li key={entry.id} lang={lang}>
          <span className="moderation-log-action">{t(moderationCopy.action[entry.action])}</span>
          {' · '}
          {/* An instant, not a calendar date: Bangkok wall-clock date + time. */}
          <time dateTime={entry.createdAt}>{formatDateTimeInstant(entry.createdAt, lang)}</time>
          {' · '}
          {/* The moderator's email is shown to the admin only. */}
          {t(moderationCopy.by)} {entry.actorEmail}
          <span className="moderation-log-note">“{entry.note}”</span>
        </li>
      ))}
    </ol>
  )
}
