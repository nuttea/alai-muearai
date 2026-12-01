/**
 * Privacy page (#/privacy) — the product's anonymity contract, stated in
 * the app itself rather than only in the README: what is stored, who can see
 * it, how long it lives, and how to delete it. Every sentence here must
 * match the code; when one of them changes, this page changes with it.
 *
 * What it must NOT claim: that nobody can ever know who a visitor is. The
 * honest contract is "anonymous by default": Google sign-in is optional and
 * identifies its users, the moderators can see claims to remove abuse, and
 * abuse protection necessarily looks at the network address.
 *
 * "How long we keep it" states one boundary per kind of data and promises
 * ONLY maxima that a schedule guarantees (issue #13). It never promises the
 * deletion of data a third party has already received — Cloudflare, Google
 * and Datadog keep what they got under their own retention settings. When a
 * retention window changes in the Worker, the number here changes with it
 * (REVOKED_SESSION_RETENTION_MS in src/worker/db.ts).
 *
 * The unfinished-claim line is written to stay true with or without the
 * per-tab draft storage of the drafts ticket: it promises tab-only lifetime
 * and nothing about surviving a reload. That ticket may add the reload
 * sentence; it must keep "this tab only" and "cleared on save or discard".
 *
 * Tags: page, privacy, anonymity-contract, i18n, retention
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/logging.ts, src/client/telemetry.ts, src/worker/index.ts
 *          (DELETE /api/auth/account), src/worker/app.ts (scheduled cleanup),
 *          src/worker/db.ts (REVOKED_SESSION_RETENTION_MS),
 *          src/worker/auth/guest_limit_do.ts, src/client/pages/AccountPage.tsx,
 *          docs/api.md, README.md, tests/client/privacyPage.test.ts
 */

import { useApp } from '../context'

interface Section {
  th: { title: string; points: string[] }
  en: { title: string; points: string[] }
}

/**
 * Days a sign-out revocation (the server's list of session ids that were
 * signed out) is kept before the daily cleanup removes it. Mirrors
 * REVOKED_SESSION_RETENTION_MS (31 days, one day more than the longest
 * session lifetime) — a session signed out today could not work again
 * anyway once its token has expired.
 */
export const REVOKED_SESSION_RETENTION_DAYS = 31

export function privacySections(ttlDays: number): Section[] {
  return [
    {
      th: {
        title: 'ค่าเริ่มต้น: เราไม่รู้ว่าคุณคือใคร',
        points: [
          'ใช้งานได้โดยไม่ต้องใช้อีเมล ชื่อ เบอร์โทร หรือ Google — บัญชีคือรหัสสุ่มกับรหัสกู้คืนหนึ่งชุด',
          'เราไม่ขอทะเบียนรถ เลขตัวถัง (VIN) รูปถ่าย หรือที่อยู่ และระบบไม่รับเลขตัวถังหรือเลขพัสดุในช่องอะไหล่',
          'เราเก็บเฉพาะแฮชของรหัสกู้คืน ไม่เคยเก็บรหัสจริง จึงไม่มีใครดูรหัสของคุณย้อนหลังได้',
        ],
      },
      en: {
        title: 'By default: we do not know who you are',
        points: [
          'No email, name, phone or Google is needed — an account is a random id plus one recovery key.',
          'We never ask for plates, VINs, photos or addresses, and the system refuses VINs and tracking numbers in part fields.',
          'We store only a hash of your recovery key, never the key itself, so nobody can look it up afterwards.',
        ],
      },
    },
    {
      th: {
        title: 'สิ่งที่เราเก็บ',
        points: [
          'เคลมของคุณ: รุ่นรถ สาเหตุ วันที่เปิดเคลม ชนิดอะไหล่ และวันที่ที่คุณใส่ (วันคาดว่าจะมาถึง วันมาถึงจริง วันซ่อมเสร็จ)',
          'ที่คุณเลือกใส่เอง: หมายเลขอะไหล่ จังหวัด อู่ คำตอบเรื่องรถสำรอง และโน้ตส่วนตัว',
          'การเข้าสู่ระบบมีอายุ ' + ttlDays + ' วันต่อเครื่อง หลังจากนั้นต้องใช้รหัสกู้คืนหรือ Google อีกครั้ง',
          'รายการที่ออกจากระบบ: เมื่อคุณออกจากระบบ เราเก็บรหัสของเซสชันนั้นไว้ในรายการที่ปฏิเสธ เพื่อให้คุกกี้เดิมใช้ไม่ได้ — เป็นรหัสสุ่มที่ไม่ผูกกับบัญชี',
        ],
      },
      en: {
        title: 'What we store',
        points: [
          'Your claims: car model, reason, the claim start date, part kinds, and the dates you enter (Tesla’s expected date, the actual arrival, the finish date).',
          'What you choose to add: part number, province, shop, the loaner-car answers, and private notes.',
          'A sign-in lasts ' + ttlDays + ' days per device; after that the recovery key (or Google) is needed again.',
          'Sign-out records: when you sign out we keep that session’s random id on a list that refuses it, so a cookie you no longer use cannot get back in. It is not linked to an account.',
        ],
      },
    },
    {
      th: {
        title: 'ใครเห็นข้อมูลของคุณ',
        points: [
          'คุณเอง และผู้ดูแลระบบที่ได้รับอนุญาต เพื่อกลั่นกรองเนื้อหาเท่านั้น ไม่ใช่แค่คุณคนเดียว',
          'หน้าสาธารณะเห็นเฉพาะตัวเลขรวม: ใช้มัธยฐาน แสดงเมื่อมีอย่างน้อย 5 เคลม ปัดจำนวนเป็นหลัก 5 และไม่เผยแพร่ข้อความอิสระ',
          'อะไหล่ที่มีพร้อมส่งไม่ถูกรายงาน ตัวเลขเวลารอจึงหมายถึงอะไหล่ที่ต้องรอเท่านั้น',
        ],
      },
      en: {
        title: 'Who can see your data',
        points: [
          'You, and the authorised moderators — only to remove abuse. Not you alone.',
          'Public pages show aggregates only: medians, at least 5 claims before anything appears, counts rounded to 5, and no free text is ever published.',
          'In-stock parts are not reported, so every wait figure describes parts people had to wait for.',
        ],
      },
    },
    {
      th: {
        title: 'Google เป็นทางเลือก',
        points: [
          'ถ้าเลือกใช้ Google เราจะได้รับและเก็บชื่อกับอีเมลของคุณ และจะโหลดสคริปต์ของ Google เมื่อคุณเปิดส่วนนั้นเท่านั้น',
          'บัญชี Google กับบัญชีแบบไม่ระบุตัวตนเป็นคนละบัญชี และไม่สามารถรวมกันได้',
        ],
      },
      en: {
        title: 'Google is optional',
        points: [
          'If you choose Google we receive and store your name and email, and Google’s script loads only when you open that section.',
          'A Google account and an anonymous account are separate and cannot be merged.',
        ],
      },
    },
    {
      th: {
        title: 'เราเก็บไว้นานแค่ไหน',
        points: [
          'เคลมและบัญชี: เก็บจนกว่าคุณจะลบเอง — ไม่มีการลบอัตโนมัติ และลบบัญชีแล้วหายถาวร',
          'เคลมที่ยังไม่ได้บันทึก: ร่างอยู่ในแท็บนี้เท่านั้น และไม่มีอะไรส่งถึงเราจนกว่าคุณจะกดบันทึก ระบบจะลบร่างเมื่อบันทึก ทิ้งร่าง หรือออกจากระบบ และร่างจะหมดอายุใน 7 วัน ร่างไม่เก็บรหัสกู้คืนของคุณ',
          'รายการออกจากระบบ: เก็บ ' + REVOKED_SESSION_RETENTION_DAYS + ' วัน แล้วลบด้วยงานทำความสะอาดรายวัน (อาจนานกว่านั้นไม่เกินราวหนึ่งวัน) งานนี้ทำงานเอง ไม่ต้องมีใครใช้แอป',
          'ตัวนับการใช้งานเกินกำหนด: นับเป็นช่วง 1 นาที และลบข้อมูลที่เก่ากว่าหนึ่งชั่วโมงทิ้ง',
          'บันทึกการทำงาน: มีเฉพาะชื่อเส้นทางและสถานะ ไม่มีรหัสบัญชี รหัสเคลม หรือที่อยู่ IP — ส่งต่อให้ Datadog และอยู่ตามระยะเวลาเก็บที่ตั้งไว้ใน Datadog',
        ],
      },
      en: {
        title: 'How long we keep it',
        points: [
          'Claims and account: until you delete them — there is no automatic deletion, and deleting the account is permanent.',
          'An unfinished claim: a draft lives in this tab only and nothing reaches us until you press save. It is cleared when you save, discard it or sign out, and it expires after 7 days. It never contains your recovery key.',
          'Sign-out records: kept for ' + REVOKED_SESSION_RETENTION_DAYS + ' days, then removed by a daily cleanup (so in practice up to about a day longer). The cleanup runs whether or not anyone is using the app.',
          'Rate-limit counters: counted in 1-minute windows, and anything older than one hour is deleted.',
          'Operational logs: route names and status only — no account ids, claim ids or IP addresses. They are forwarded to Datadog and kept for the period set in Datadog’s retention settings.',
        ],
      },
    },
    {
      th: {
        title: 'การป้องกันการใช้งานในทางที่ผิด และการติดตามข้อผิดพลาด',
        points: [
          'การสร้างบัญชีและการกู้คืนต้องผ่าน Cloudflare Turnstile และมีการจำกัดจำนวนครั้งตามที่อยู่เครือข่าย ซึ่งเก็บชั่วคราวไม่เกินหนึ่งชั่วโมง',
          'เราใช้ Datadog เพื่อดูข้อผิดพลาดและความเร็วของระบบ: ไม่ส่งรหัสบัญชีของคุณ ไม่บันทึกวิดีโอหน้าจอ (ปิด session replay) และแทนที่รหัสเคลมด้วยชื่อเส้นทางก่อนส่ง',
          'ตัวอ่านภาพ (OCR) ทำงานในเครื่องของคุณทั้งหมด ภาพไม่เคยถูกอัปโหลด',
        ],
      },
      en: {
        title: 'Abuse protection and error tracking',
        points: [
          'Creating and recovering an account passes Cloudflare Turnstile and is rate-limited by network address, which is kept for at most one hour.',
          'We use Datadog to see errors and speed: no account ids are sent, screen recording (session replay) is off, and claim ids are replaced by route names before anything leaves.',
          'The screenshot reader (OCR) runs entirely on your device — images are never uploaded.',
        ],
      },
    },
    {
      th: {
        title: 'ลบได้ทุกเมื่อ',
        points: [
          'ลบเคลมทีละรายการได้จากหน้าเคลม หรือลบบัญชีพร้อมทุกเคลมได้จากหน้าบัญชี — ลบแล้วหายถาวร',
          'สถิติสาธารณะเป็นตัวเลขรวม จึงไม่สามารถถอดเคลมที่ลบไปแล้วออกจากค่ามัธยฐานย้อนหลังได้',
          'การลบใช้กับข้อมูลในระบบของเราเท่านั้น — สิ่งที่ส่งให้บริการภายนอกไปแล้ว (Cloudflare, Google, Datadog) จะอยู่ตามระยะเวลาเก็บที่บริการนั้นตั้งไว้',
        ],
      },
      en: {
        title: 'Delete at any time',
        points: [
          'Delete a claim from its page, or the account with every claim from the account page — deletion is permanent.',
          'Public statistics are aggregates, so a deleted claim cannot be subtracted from a median that was already published.',
          'Deleting covers data in our own system only. What a third party has already received (Cloudflare, Google, Datadog) stays for that service’s own retention period.',
        ],
      },
    },
  ]
}

export function PrivacyPage() {
  const { lang, meta } = useApp()
  const sections = privacySections(meta?.sessionTtlDays ?? 30)
  return (
    <div className="privacy-page">
      <div className="section-head" style={{ marginTop: 0 }}>
        <div>
          <span className="kicker" lang={lang}>{lang === 'th' ? 'ความเป็นส่วนตัว' : 'Privacy'}</span>
          <h1 className="section-title" lang={lang}>
            {lang === 'th' ? 'สิ่งที่เราเก็บ และไม่เก็บ' : 'What we store — and do not store'}
          </h1>
          <p className="section-sub" lang={lang}>
            {lang === 'th'
              ? 'โครงการชุมชนที่ใช้งานโดยไม่ระบุตัวตนเป็นค่าเริ่มต้น — นี่คือข้อตกลงที่ตรงตามจริง ไม่ใช่คำโฆษณา'
              : 'A community project that is anonymous by default — this is the agreement as it actually works, not a slogan.'}
          </p>
        </div>
      </div>
      <div className="privacy-grid">
        {sections.map((section, i) => (
          <section className="card card-pad" key={i}>
            <h2 className="note-title" lang={lang}>{lang === 'th' ? section.th.title : section.en.title}</h2>
            <ul className="privacy-list">
              {(lang === 'th' ? section.th.points : section.en.points).map((point, j) => (
                <li key={j} lang={lang}>{point}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
