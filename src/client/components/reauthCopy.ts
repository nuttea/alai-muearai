/**
 * Copy of the in-place re-authentication panel (#15) and of the interrupted
 * actions it names — { th, en } pairs, picked by the UI language.
 *
 * Every string is one language per side: the English side carries no Thai.
 *
 * Tags: i18n, copy, reauth, issue-15, expected-owner
 * Model: glm-5.4 (ZCode)
 * Related: src/client/components/ReauthPanel.tsx, src/client/reauth.ts (ReauthKind),
 *          src/worker/auth/expectedOwner.ts (account_mismatch),
 *          tests/client/bilingualCopy.test.tsx
 */

import type { ReauthKind } from '../reauth'

type Pair = { th: string; en: string }

/** What was interrupted, as something that follows "the app did not …". */
export const REAUTH_ACTION: Record<ReauthKind, Pair> = {
  create: { th: 'บันทึกเคลม', en: 'save the claim' },
  update: { th: 'บันทึกการแก้ไข', en: 'save the changes' },
  'part-arrival': { th: 'บันทึกวันที่อะไหล่มาถึง', en: 'record the arrival date' },
  finish: { th: 'บันทึกวันซ่อมเสร็จ', en: 'record the finish date' },
  reopen: { th: 'ล้างวันซ่อมเสร็จ', en: 'clear the finish date' },
  loaner: { th: 'บันทึกคำตอบเรื่องรถสำรอง', en: 'save the loaner answer' },
  'delete-claim': { th: 'ลบเคลม', en: 'delete the claim' },
  'delete-account': { th: 'ลบบัญชี', en: 'delete the account' },
  'rotate-key': { th: 'เปลี่ยนรหัสกู้คืน', en: 'rotate the recovery key' },
}

export const reauthCopy = {
  title: {
    th: 'การเข้าสู่ระบบหมดอายุ — สิ่งที่คุณกรอกยังอยู่ครบ',
    en: 'Your sign-in has expired — everything you typed is still here',
  },
  /** `{action}` is the interrupted action in the UI language. */
  lede: {
    th: 'เข้าสู่ระบบด้วยรหัสกู้คืนของบัญชีนี้อีกครั้ง แล้วแอปจะ{action}ให้คุณ — เพียงครั้งเดียว',
    en: 'Sign in again with the recovery key of THIS account, and the app will {action} for you — once.',
  },
  checking: {
    th: 'กำลังตรวจสอบการเชื่อมต่อ…',
    en: 'Checking your connection…',
  },
  /** `{action}` is the interrupted action in the UI language. */
  confirm: {
    th: 'คุณเข้าสู่ระบบกลับมาแล้ว เพื่อความปลอดภัย แอปไม่ได้{action}ให้เอง โปรดยืนยันอีกครั้ง',
    en: 'You are signed in again. For your safety, the app did not {action} on its own — please confirm it again.',
  },
  wrongOwner: {
    th: 'นี่เป็นบัญชีอื่น ไม่ใช่บัญชีที่คุณกรอกอยู่ จึงไม่มีอะไรถูกส่งหรือบันทึก และสิ่งที่คุณกรอกไว้ไม่ได้ย้ายไปที่บัญชีนั้น ระบบออกจากระบบของบัญชีนั้นให้แล้ว โปรดใช้รหัสกู้คืนของบัญชีเดิม',
    en: 'This is a different account from the one you were working in. Nothing was sent or saved, and what you typed was not handed over to it. You have been signed out of that account again — use the recovery key of the original account.',
  },
  /**
   * Account changed in another tab (409 account_mismatch): the page acts for
   * one account, the browser's cookie for another. Nothing was done and
   * nobody was signed out; the page must be reloaded.
   */
  accountChangedTitle: {
    th: 'บัญชีที่ลงชื่อเข้าใช้เปลี่ยนไป — สิ่งที่คุณกรอกยังอยู่ครบ',
    en: 'The signed-in account changed — everything you typed is still here',
  },
  accountChangedKicker: {
    th: 'บัญชีไม่ตรงกัน',
    en: 'Account changed',
  },
  /** `{action}` is the action that was refused, in the UI language. */
  accountChanged: {
    th: 'คุณลงชื่อเข้าใช้เป็นบัญชีอื่นในแท็บอื่น จึงไม่สามารถ{action}ให้บัญชีที่หน้านี้แสดงอยู่ได้ ไม่มีอะไรถูกส่งหรือบันทึก และไม่มีบัญชีใดถูกลบ สิ่งที่คุณกรอกไว้ยังอยู่บนหน้านี้ แต่ต้องโหลดหน้าใหม่ก่อนจึงจะทำต่อได้ ถ้าต้องการทำต่อในฐานะบัญชีเดิม โปรดลงชื่อเข้าใช้เป็นบัญชีนั้นก่อนโหลดหน้าใหม่',
    en: 'You signed in to a different account in another tab, so this page cannot {action} for the account it shows. Nothing was sent or saved, and no account was deleted. What you typed is still on this page, but it must be reloaded before you can continue — to continue as the original account, sign in as that account first, then reload.',
  },
  close: {
    th: 'ปิดข้อความนี้',
    en: 'Close this message',
  },
  working: {
    th: 'กำลังบันทึก…',
    en: 'Saving…',
  },
  confirmButton: {
    th: 'ยืนยัน',
    en: 'Confirm',
  },
  cancel: {
    th: 'ยกเลิก',
    en: 'Cancel',
  },
  notNow: {
    th: 'ไม่ใช่ตอนนี้',
    en: 'Not now',
  },
  tryAnotherKey: {
    th: 'ลองใช้รหัสอื่น',
    en: 'Try another key',
  },
  /** The Google script could not load (reported by GoogleSignInSection). */
  googleFailed: {
    th: 'เข้าสู่ระบบด้วย Google ไม่สำเร็จ',
    en: 'Google sign-in failed',
  },
} satisfies Record<string, Pair>
