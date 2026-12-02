/**
 * The privacy page's retention section, as promises: one boundary per kind
 * of data, in both languages, with the sign-out window bound to the Worker
 * constant instead of a hand-copied number (issue #13).
 *
 * Tags: tests, privacy-page, retention, i18n
 * Model: glm-5.4 (ZCode)
 * Related: src/client/pages/PrivacyPage.tsx, src/worker/db.ts
 *   (REVOKED_SESSION_RETENTION_MS), tests/worker/revocationRetention.test.ts,
 *   docs/api.md
 */

import { describe, expect, it } from 'vitest'
import { privacySections, REVOKED_SESSION_RETENTION_DAYS } from '../../src/client/pages/PrivacyPage'
import { REVOKED_SESSION_RETENTION_MS } from '../../src/worker/db'

const DAY_MS = 24 * 60 * 60 * 1000

function retentionSection() {
  const sections = privacySections(30)
  const section = sections.find((s) => s.en.title === 'How long we keep it')
  if (section === undefined) throw new Error('the privacy page has no retention section')
  return section
}

describe('privacy retention section', () => {
  it('states one boundary for each kind of data, in English and in Thai', () => {
    const section = retentionSection()
    expect(section.th.title).toBe('เราเก็บไว้นานแค่ไหน')
    // Same number of points in both languages: no language is told less.
    expect(section.th.points).toHaveLength(5)
    expect(section.en.points).toHaveLength(5)
    // Each point is written in its own language (product names aside).
    for (const point of section.th.points) expect(point).toMatch(/[\u0E00-\u0E7F]/)
    for (const point of section.en.points) expect(point).toMatch(/[A-Za-z]{4,}/)
  })

  it('promises the sign-out maximum the Worker actually keeps', () => {
    expect(REVOKED_SESSION_RETENTION_MS).toBe(REVOKED_SESSION_RETENTION_DAYS * DAY_MS)
    const en = retentionSection().en.points.join(' ')
    expect(en).toContain('kept for ' + REVOKED_SESSION_RETENTION_DAYS + ' days')
    expect(en).toContain('daily cleanup')
    const th = retentionSection().th.points.join(' ')
    expect(th).toContain('เก็บ ' + REVOKED_SESSION_RETENTION_DAYS + ' วัน')
    expect(th).toContain('รายวัน')
  })

  it('does not promise deletion of data a third party already has', () => {
    const { th, en } = retentionSection()
    const all = [...privacySections(30).flatMap((s) => [...s.th.points, ...s.en.points])]
    expect(all.join(' ')).toContain('retention settings')
    // A retention maximum must never be promised without its schedule.
    expect(en.points.join(' ')).not.toMatch(/forever|never deleted/)
    expect(th.points.join(' ')).not.toContain('ตลอดไป')
    // An unfinished claim is promised to be tab-only and unsent until save.
    const unfinished = retentionSection().en.points.find((p) => p.startsWith('An unfinished claim:'))
    expect(unfinished).toBeDefined()
    expect(unfinished).toContain('in this tab only')
    expect(unfinished).toContain('until you press save')
    expect(unfinished).toContain('never contains your recovery key')
  })
})
