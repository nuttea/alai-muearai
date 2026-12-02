/**
 * Account page copy as { th, en } pairs — the one place the page's headings,
 * labels and explainers live (issue #19: every user-visible string follows
 * the UI language, nothing is Thai-only). Kept as data so a node-env test
 * can enumerate the strings without rendering the page.
 *
 * Tags: copy, i18n, account
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/AccountPage.tsx, tests/client/bilingualCopy.test.tsx
 */

export type Lang = 'th' | 'en'
export type Copy = { th: string; en: string }

export const accountCopy = {
  kicker: { th: 'บัญชี', en: 'Account' },
  heading: { th: 'บัญชีของฉัน', en: 'My account' },
  kindGuest: {
    th: 'บัญชีผู้เยี่ยมชม — เข้าสู่ระบบด้วยรหัสกู้คืน ไม่มีรหัสผ่านและไม่มีอีเมล',
    en: 'Guest account — signs in with a recovery key; no password, no email',
  },
  kindGoogle: { th: 'บัญชี Google', en: 'Google account' },
  kickerKey: { th: 'รหัสกู้คืน', en: 'Recovery key' },
  keyTitle: { th: 'รหัสกู้คืนของคุณ', en: 'Your recovery key' },
  /** `sessionTtlDays` is the worker's published sign-in lifetime. */
  keyLede: (sessionTtlDays: number): Copy => ({
    th: `บัญชีนี้ไม่มีรหัสผ่าน — รหัสกู้คืนคือวิธีเดียวที่จะกลับเข้าสู่ระบบได้ ทั้งจากเครื่องอื่น และจากเครื่องนี้เองเมื่อการเข้าสู่ระบบหมดอายุในอีก ${sessionTtlDays} วัน ระบบจะไม่แสดงรหัสปัจจุบันอีก การหมุนเวียนต้องใช้รหัสปัจจุบันเพื่อยืนยันตัวตน`,
    en: `This account has no password. Your recovery key is the only way back in — from another device, and from this one once your sign-in expires in ${sessionTtlDays} days. The current key is never shown again; rotating requires it.`,
  }),
  rotate: { th: 'เปลี่ยนรหัสกู้คืน', en: 'Replace recovery key' },
  confirmRotate: { th: 'ยืนยันเปลี่ยนรหัส', en: 'Confirm replacement' },
  rotateWarn: {
    th: 'การหมุนเวียนจะทำให้รหัสเดิมใช้ไม่ได้ทันที และรหัสใหม่จะแสดงเพียงครั้งเดียว',
    en: 'Rotating invalidates the old key immediately; the new key is shown only once.',
  },
  kickerSecurity: { th: 'ความปลอดภัยของการเข้าสู่ระบบ', en: 'Sign-in security' },
  securityTitle: { th: 'ความปลอดภัยของการเข้าสู่ระบบ', en: 'Sign-in security' },
  securityLede: {
    th: 'คุณเข้าสู่ระบบด้วย Google — การเปลี่ยนรหัสผ่าน ยืนยันตัวตนแบบ 2 ชั้น และการกู้คืนบัญชี จัดการได้จากการตั้งค่าบัญชี Google ของคุณเอง',
    en: 'You sign in with Google. Password changes, 2-step verification, and account recovery are managed in your Google Account settings.',
  },
  kickerDelete: { th: 'ลบบัญชี', en: 'Delete' },
  /** Strings built inline on the page; kept here so the test covers them too. */
  loading: { th: 'กำลังโหลด…', en: 'Loading…' },
  guestName: { th: 'ผู้เยี่ยมชม', en: 'Guest' },
  currentKey: { th: 'รหัสกู้คืนปัจจุบัน', en: 'Current recovery key' },
  currentKeyMissing: { th: 'กรุณาใส่รหัสกู้คืนปัจจุบัน', en: 'Please enter your current recovery key.' },
  backToAccount: { th: 'กลับไปหน้าบัญชี', en: 'Back to account' },
} as const
