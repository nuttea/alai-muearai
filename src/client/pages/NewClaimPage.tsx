/**
 * New claim — POST /api/claims with the parts array riding in the payload.
 *
 * Tags: page, claims, create
 * Model: glm-5.3-flash
 * Related: src/client/components/ClaimForm.tsx, src/client/api.ts (createClaim)
 */

import { useCallback, useState } from 'react'
import { api } from '../api'
import { ErrorBanner } from '../components/ErrorBanner'
import { messageFor } from '../errors'
import { ClaimForm, type ClaimFormInput } from '../components/ClaimForm'
import { useApp } from '../context'
import { ReauthPanel } from '../components/ReauthPanel'
import { useReauth } from '../useReauth'

export function NewClaimPage() {
  const { meta, metaLoading, metaError, reloadMeta, lang } = useApp()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** Resolves true only when the claim was saved — the form stays a
   *  protected draft otherwise. The route change happens BEFORE this
   *  resolves, and the form marks itself clean first, so the draft guard
   *  never prompts after a successful save. */
  // In-place re-authentication (#15): a save refused because the sign-in ran
  // out asks for a sign-in HERE, keeps the form and its draft, and replays the
  // save once — same account only.
  const reauth = useReauth()
  const ownerId = useApp().session?.id ?? ''

  const submit = useCallback(async (input: ClaimFormInput): Promise<boolean> => {
    setBusy(true)
    setError(null)
    const saved = await reauth.run(
      {
        kind: 'create',
        ownerId,
        payload: input,
        request: (payload) => api.createClaim(payload),
        onDone: (claim) => {
          window.location.hash = `#/claims/${claim.id}`
        },
      },
      (err) =>
        setError(
          messageFor(err, lang, (lang === 'th' ? 'บันทึกเคลมไม่สำเร็จ' : 'Could not save the claim')),
        ),
    )
    setBusy(false)
    return saved
  }, [reauth.run, ownerId, lang])

  const t = (th: string, en: string) => (lang === 'th' ? th : en)

  return (
    <>
      <div className="section-head" style={{ marginTop: 0 }}>
        <div>
          <span className="kicker" lang={lang}>{t('เคลมใหม่', 'New claim')}</span>
          <h1 className="section-title" lang={lang}>{t('เขียนเคลมใหม่', 'New claim')}</h1>
          <p className="section-sub" lang={lang}>
            {t(
              'ตอบ 4 ข้อ (รุ่น เหตุผล วันเริ่มเคลม อะไหล่ที่ต้องรอ) แล้วกดบันทึก — กลับมาอัปเดตเมื่ออะไหล่มาถึงหรือซ่อมเสร็จได้ทุกเมื่อ',
              'Four quick answers — model, reason, claim start, waiting part — then save. Come back any time to mark a part arrived or the repair finished.',
            )}
          </p>
        </div>
      </div>

      {metaError ? <ErrorBanner error={metaError} onRetry={() => void reloadMeta()} /> : null}

      <div className="card card-pad">
        {metaLoading ? (
          <div className="skeleton">
            <div className="skeleton-line w-40" />
            <div className="skeleton-line w-80" />
            <div className="skeleton-line w-60" />
            <div className="skeleton-line w-40" />
          </div>
        ) : (
          <ClaimForm
            meta={meta}
            submitLabel={t('บันทึกเคลม', 'Save claim')}
            busy={busy || reauth.view !== null}
            error={error}
            onSubmit={submit}
          />
        )}
      </div>

      <ReauthPanel controller={reauth} />
    </>
  )
}
