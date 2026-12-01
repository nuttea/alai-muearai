/**
 * Show-once recovery key display — the only screen that ever renders a key.
 *
 * Security contract (enforced here and in src/client/api.ts):
 *   - The server returns a recoveryKey exactly once (create / rotate); this
 *     panel renders it from in-memory state ONLY. Never localStorage,
 *     sessionStorage, console, React devtools hints, or any URL/fragment.
 *   - Leaving this screen without saving loses the key forever. Acknowledgment
 *     is the checkbox PLUS the Done button; until Done, every escape route is
 *     guarded: beforeunload warns on refresh/close, navigationGuard.ts
 *     intercepts same-document navigation (header links, in-page anchors,
 *     programmatic hash writes, browser Back/Forward), and the key is held
 *     in recoveryKeyStore.ts so App re-shows the panel after ANY route
 *     change until it is acknowledged.
 *   - Copy/Download are local-only user actions (clipboard API + Blob); no
 *     network request carries the key after the one that returned it.
 *
 * Tags: auth, guest, recovery-key, security, show-once
 * Language (issue #19): the title, the buttons, the copy-failure line and the
 * leave confirmation follow the UI language. The warning block, the rules
 * list and the saved-confirmation stay deliberately bilingual (each span
 * tagged with its own language) — losing this key means losing the account.
 *
 * Model: glm-5.4 (ZCode)
 * Related: src/client/api.ts (createGuestAccount, rotateRecoveryKey),
 *          src/client/navigationGuard.ts, src/client/recoveryKeyStore.ts,
 *          src/client/pages/SignInPage.tsx, src/client/pages/AccountPage.tsx
 */

import { useEffect, useRef, useState } from 'react'
import { attachSameDocNavGuard, browserNavGuardHost } from '../navigationGuard'
import { useApp } from '../context'
import {
  clearPendingRecoveryKey,
  registerPendingRecoveryKey,
  type KeyReason,
} from '../recoveryKeyStore'

const DOWNLOAD_FILENAME = 'alai-muearai-recovery-key.txt'

/**
 * Confirm copy for same-document navigation attempts (header links, browser
 * Back, programmatic hash writes). Synchronous on purpose: window.confirm
 * blocks the event dispatch, so React cannot re-render the route (and the
 * panel cannot unmount) before the user answers.
 */
const LEAVE_CONFIRM_MESSAGE = {
  th: 'รหัสกู้คืนยังไม่ได้รับการยืนยันว่าบันทึกไว้แล้ว — รหัสนี้จะแสดงเพียงครั้งเดียว\nยกเลิก = อยู่หน้านี้เพื่อบันทึกรหัส · ตกลง = ไปหน้าอื่นต่อ โดยรหัสจะยังแสดงบนจอจนกว่าจะกดยืนยันบันทึก',
  en: 'Your recovery key has not been confirmed as saved — it is shown only once.\nCancel = stay and save it now. OK = continue; the key stays on screen until you confirm saving it.',
} as const

export type { KeyReason }

/** Panel headings in both languages (issue #19 — the title used to be Thai-only). */
export const KEY_HEADINGS: Record<KeyReason, { kicker: { th: string; en: string }; title: { th: string; en: string } }> = {
  created: {
    kicker: { th: 'รหัสกู้คืน', en: 'Recovery key' },
    title: { th: 'บันทึกรหัสกู้คืนของคุณ', en: 'Save your recovery key' },
  },
  rotated: {
    kicker: { th: 'รหัสกู้คืนใหม่', en: 'New recovery key' },
    title: { th: 'รหัสกู้คืนใหม่ของคุณ', en: 'Your new recovery key' },
  },
}

/**
 * TH + EN explanation of what just happened and what happens next. The
 * created copy names BOTH ways back: another device, and THIS device once
 * the sign-in expires — owners who assumed they would stay signed in on
 * their own phone were the ones who lost their claims after a few weeks.
 * `sessionTtlDays` is the worker's published sign-in lifetime.
 */
export function reasonCopy(reason: KeyReason, sessionTtlDays = 30): { th: string; en: string } {
  if (reason === 'created') {
    return {
      th: `บัญชีของคุณพร้อมใช้แล้ว — ไม่มีรหัสผ่าน ไม่มีอีเมล รหัสกู้คืนด้านล่างคือวิธีเดียวที่จะกลับเข้าสู่ระบบได้ ทั้งจากเครื่องอื่น และจากเครื่องนี้เองเมื่อการเข้าสู่ระบบหมดอายุในอีก ${sessionTtlDays} วัน`,
      en: `Your account is ready — no password, no email. The recovery key below is the only way back in: from another device, AND from this one once your sign-in expires in ${sessionTtlDays} days.`,
    }
  }
  return {
    th: 'หมุนเวียนรหัสสำเร็จแล้ว รหัสกู้คืนเดิมใช้ไม่ได้อีกต่อไปทันที — ใช้รหัสใหม่ด้านล่างแทนตั้งแต่บัดนี้',
    en: 'Rotation succeeded. The previous key is invalid immediately — use the new key below from now on.',
  };
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Clipboard API may be unavailable (insecure context) — execCommand fallback.
    try {
      const scratch = document.createElement('textarea')
      scratch.value = text
      scratch.setAttribute('readonly', '')
      scratch.style.position = 'fixed'
      scratch.style.opacity = '0'
      document.body.appendChild(scratch)
      scratch.select()
      const ok = document.execCommand('copy')
      scratch.remove()
      return ok
    } catch {
      return false
    }
  }
}

export function RecoveryKeyPanel({
  recoveryKey,
  reason,
  onDone,
  doneLabel,
}: {
  recoveryKey: string
  reason: KeyReason
  onDone: () => void
  /** Overrides the acknowledgment button label (defaults to the bilingual standard). */
  doneLabel?: string
}) {
  const { meta, lang } = useApp()
  const t = (th: string, en: string) => (lang === 'th' ? th : en)
  const [savedConfirmed, setSavedConfirmed] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'failed'>('idle')
  const copyTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(copyTimer.current), [])

  // Hold the key so App can re-render this panel after any route change
  // until it is acknowledged (see recoveryKeyStore.ts). Idempotent for the
  // StrictMode double mount and for the takeover instance.
  useEffect(() => {
    registerPendingRecoveryKey({ key: recoveryKey, reason })
  }, [recoveryKey, reason])

  // Block same-document navigation (header links, in-page anchors,
  // programmatic hash writes, browser Back/Forward) — none of these fire
  // beforeunload. Armed for the panel's whole lifetime: acknowledgment is
  // the Done button below, not the checkbox.
  useEffect(() => {
    return attachSameDocNavGuard(browserNavGuardHost(), {
      confirmLeave: () => window.confirm(lang === 'th' ? LEAVE_CONFIRM_MESSAGE.th : LEAVE_CONFIRM_MESSAGE.en),
    })
  }, [lang])

  // Warn before refresh/close — reloading this screen destroys the key
  // permanently (in-memory only; nothing is ever persisted).
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const handleDone = () => {
    // Acknowledgment releases the hold; onDone then hands control back to
    // the parent (page-level state or the takeover's route decision).
    clearPendingRecoveryKey()
    onDone()
  }

  const heading = KEY_HEADINGS[reason]
  const copy = reasonCopy(reason, meta?.sessionTtlDays)

  const handleCopy = () => {
    void copyText(recoveryKey).then((ok) => {
      setCopyState(ok ? 'ok' : 'failed')
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopyState('idle'), 4000)
    })
  }

  const handleDownload = () => {
    const blob = new Blob(
      [
        'Alai Muearai — รหัสกู้คืนบัญชี / account recovery key\n\n',
        recoveryKey,
        '\n\nเก็บไว้ในที่ปลอดภัย เพียงครั้งเดียวเท่านั้นที่ระบบแสดงรหัสนี้ — หากสูญหายจะเข้าสู่ระบบไม่ได้อีก\n',
        'Keep this file somewhere safe. This key is shown only once and cannot be reissued if lost.\n',
      ],
      { type: 'text/plain;charset=utf-8' },
    )
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = DOWNLOAD_FILENAME
    anchor.click()
    // Revoke on the next tick so the download has started before teardown.
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  return (
    <div className="center-page key-page">
      <div className="card card-pad key-panel">
        <span className="kicker" lang={lang}>{t(heading.kicker.th, heading.kicker.en)}</span>
        <h1 className="key-title" lang={lang}>{t(heading.title.th, heading.title.en)}</h1>

        <div className="key-warning" role="alert">
          <strong lang="th">แสดงเพียงครั้งเดียว — ระบบจะไม่แสดงรหัสนี้อีกครั้ง</strong>
          <span lang="th">{copy.th}</span>
          <span className="key-warning-en" lang="en">
            Shown only once — this screen will never display it again. {copy.en}
          </span>
        </div>

        <code className="recovery-key mono" lang="en">{recoveryKey}</code>

        <div className="key-actions">
          <button className="btn btn-ghost btn-sm" onClick={handleCopy} lang={lang}>
            {copyState === 'ok' ? t('คัดลอกแล้ว', 'Copied') : t('คัดลอก', 'Copy')}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={handleDownload} lang={lang}>
            {t('ดาวน์โหลดไฟล์ .txt', 'Download .txt')}
          </button>
        </div>
        {copyState === 'failed' ? (
          <span className="key-copy-failed" lang={lang} role="alert">
            {t('คัดลอกอัตโนมัติไม่สำเร็จ — กรุณาเลือกข้อความแล้วคัดลอกด้วยตนเอง', 'Auto-copy failed — please select the key and copy manually.')}
          </span>
        ) : null}

        <ul className="key-rules">
          <li lang="th">เก็บไว้ในที่ปลอดภัย เช่น รหัสผ่านบนคลาวด์ หรือจดใส่กระดาษ (Keep it in a safe place — password manager or paper.)</li>
          <li lang="th">ห้ามแชร์กับใคร — ทีมงานจะไม่ขอรหัสกู้คืนจากคุณเด็ดขาด (Never share it — staff will never ask for your recovery key.)</li>
          <li lang="th">สูญหาย = เข้าสู่ระบบไม่ได้ และไม่มีทางออกใหม่ (Lost key means losing access permanently; it cannot be reissued.)</li>
        </ul>

        <label className="save-check">
          <input
            type="checkbox"
            checked={savedConfirmed}
            onChange={(event) => setSavedConfirmed(event.target.checked)}
          />
          <span lang="th">
            ฉันบันทึกรหัสนี้ไว้ในที่ปลอดภัยแล้ว และเข้าใจว่าจะไม่เห็นรหัสนี้อีก
            <span className="key-warning-en" lang="en">
              I have saved this key somewhere safe and understand I will not see it again.
            </span>
          </span>
        </label>

        <button
          className="btn btn-primary"
          disabled={!savedConfirmed}
          onClick={handleDone}
          lang={lang}
        >
          {doneLabel ?? t('เสร็จสิ้น', 'Done')}
        </button>
      </div>
    </div>
  )
}
