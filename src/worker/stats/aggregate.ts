/**
 * Public aggregate statistics.
 *
 * PRODUCT DECISION: public statistics are DISABLED BY DEFAULT in this
 * release (the STATS_ENABLED env var is unset/"false" everywhere public,
 * including production). Thresholding plus count rounding blurs small
 * groups, but it does NOT prevent temporal (differencing) attacks: a
 * watcher polling /api/stats over days can observe exact medians, exact
 * sample sizes and count transitions, which leaks (a) that new claims or
 * completions occurred and (b) distribution shape over time.
 *
 * The published breakdowns — parts ranked by completed wait (partWait), the
 * same-shape model and reason rankings, and the shortage board (waiting:
 * parts owners are still waiting for right now) — ride the SAME gate: they
 * are served only where STATS_ENABLED="true" (dev/experiments today), never
 * in the default production refusal. Their overlap surface is deliberately
 * minimal: coarse canonical ids only, free text never published, ≥5 distinct
 * claims per published value, rounded counts, and a hard cap of 10 part rows.
 * The shortage board is the MOST differencing-prone figure (its counts move
 * with every new claim), which is one more reason it stays behind the flag.
 *
 * WAIT CLOCK (GLOSSARY "Part wait"): a part's wait runs from its own order
 * date when the owner gave one, otherwise from the claim's start date —
 * Tesla's claim screen shows no per-part order date, so the claim start is
 * the clock for nearly every part. Only in-stock parts go unreported by
 * design, so every wait figure here describes "parts people had to wait
 * for", never all parts.
 *
 * The route (src/worker/index.ts) therefore serves `emptyStats()` unless
 * STATS_ENABLED is explicitly "true" — an opt-in flag intended for the dev
 * environment and local experiments, never enabled in production until a
 * robust anti-differencing design exists (e.g., distributed noise / secure
 * aggregation over time-bounded release windows). `computeStats()` below is
 * the gated implementation the enabled path serves, over non-hidden claims
 * `computeStats()` below is
 * the gated implementation the enabled path serves, over non-hidden claims
 * pre-filtered by the caller.
 *
 * BROWSING DIMENSIONS (issue #6): the same response also carries the
 * per-SHOP breakdown and the per-PART-category model ranking, because a
 * visitor browses #/shops/:id and #/parts/:id off the very same payload.
 * They ride the identical flag and the identical gates (>= 5 distinct
 * claims per figure, rounded counts, canonical ids only). Two deliberate
 * restrictions: (a) the shop dimension lists VERIFIED shops only — a claim
 * filed under "other / not sure" has no shop id, so it can never land in a
 * shop row, and its typed text is never read here; (b) no shop carries a
 * total/ongoing/completed count, because shop totals would subtract against
 * the global summary to reveal how many "other / not sure" claims exist.
 *
 * Tags: stats, privacy, differencing, feature-flag, shops, parts, issue-6
 * Model: glm-5.3-flash (ZCode); shop/part browsing glm-5.4 (ZCode)
 * Related: src/worker/app.ts (route), src/worker/shops.ts,
 *          src/worker/meta.ts, tests/worker/stats.test.ts,
 *          tests/worker/stats.browse.test.ts, GLOSSARY.md
 */

import type {
  StatsDimensionRow,
  StatsPartModelsRow,
  StatsPartWaitRow,
  StatsResponse,
  StatsShopRow,
  StatsSummary,
  StatsWaitingRow,
} from "../../shared/api";
import { bangkokDateISO } from "../../shared/clock";
import type { ClaimRow } from "../db";
import { daysBetween } from "../claims/schema";
import { AUTHORIZED_SHOP_IDS, PART_IDS } from "../meta";

export const MIN_DISTINCT_CLAIMS = 5;

/** Maximum rows published in each per-part breakdown (limits overlap surface). */
export const MAX_PART_WAIT_ROWS = 10;

/**
 * Loaner-insight eligibility rule (product decision, 2026-11): a claim
 * counts for the loaner share when its longest known complete part wait is
 * at least this many days — "the car sat waiting over a month" is the case
 * where a loaner matters. Claims with no measurable wait are excluded from
 * the denominator entirely (unmeasurable, not ineligible).
 */
export const LOANER_ELIGIBLE_WAIT_DAYS = 30;

type Part = ClaimRow["parts"][number];

export function emptyStats(): StatsResponse {
  return {
    status: "insufficient_data",
    publication: "off",
    summary: {
      claimsTotal: null,
      ongoingClaims: null,
      completedClaims: null,
      partsOrdered: null,
      partsArrived: null,
      medianPartWaitDays: null,
      medianPartWaitSample: null,
      medianRepairDays: null,
      medianRepairSample: null,
      loanerYesShare: null,
      loanerAnswered: null,
      loanerYes: null,
      expectedKeptShare: null,
      medianSlipDays: null,
    },
    breakdowns: null,
    note: {
      en:
        "Public statistics are temporarily unavailable. We refuse to publish numbers that could " +
        "identify individuals: with today's design, even thresholded and rounded counts, exact " +
        "medians and exact sample sizes could be tracked over time (temporal differencing), and " +
        "overlapping breakdowns could re-expose suppressed small groups. Statistics return only " +
        "with a privacy design that withstands observation over time. Unknown dates are never " +
        "counted as zero; groups under five distinct claims will never be published.",
      th:
        "สถิติสาธารณะยังไม่เปิดใช้งาน เราไม่เผยแพร่ตัวเลขที่อาจระบุตัวบุคคลได้ เพราะด้วยการออกแบบปัจจุบัน " +
        "แม้จำนวนที่ปัดและจำกัดขนาดกลุ่ม ค่ามัธยฐานและขนาดตัวอย่างที่แน่นอนก็ยังถูกติดตามเมื่อเวลาผ่านไปได้ " +
        "และการแสดงผลแยกตามกลุ่มที่ซ้อนทับกันอาจทำให้กลุ่มเล็กที่ถูกซ่อนกลับถูกคำนวณกลับมาได้ " +
        "สถิติจะกลับมาเมื่อมีแนวทางความเป็นส่วนตัวที่ทนต่อการเฝ้าดูเมื่อเวลาผ่านไป วันที่ที่ไม่ทราบจะไม่ถูกนับเป็นศูนย์ " +
        "และกลุ่มที่มีน้อยกว่า 5 เคลมจะไม่ถูกเผยแพร่ตลอด",
    },
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Round to nearest 5; under 5 is withheld (null), never faked. */
function roundCount5(n: number): number | null {
  if (n < MIN_DISTINCT_CLAIMS) return null;
  return Math.round(n / 5) * 5;
}

/**
 * Today's BANGKOK calendar date — the "now" the shortage board is measured
 * against. The Worker runs in UTC, whose date is behind Bangkok from
 * midnight to 07:00; owners wait in Bangkok days.
 */
function utcToday(): string {
  return bangkokDateISO(new Date());
}

/**
 * Wait-clock start for one part (GLOSSARY "Part wait"): the part's own
 * order date when the owner gave one, otherwise the claim's start date.
 */
function waitStart(part: Part, claim: ClaimRow): string {
  return part.orderedDate ?? claim.submittedDate;
}

/**
 * Completed wait (clock start → actual arrival) for a part that has
 * arrived, in whole days. Null while the part has no arrival date, and for
 * the contradictory case of an arrival before the clock start — that is not
 * a sample and is never coerced to zero.
 */
function completedWaitDays(part: Part, claim: ClaimRow): number | null {
  if (part.arrivedDate === null || part.arrivedDate === undefined) return null;
  const days = daysBetween(waitStart(part, claim), part.arrivedDate);
  return days < 0 ? null : days;
}

/**
 * Per-part ranking of COMPLETED waits ("which parts took longest to
 * arrive").
 *
 * One SAMPLE per claim per part: a claim reporting the same partId twice
 * contributes the median of its own rows, so a single claim can never
 * weight a part's median more than any other. Groups by the canonical
 * partId ONLY — partOther/partSku free text is never published. Each
 * published row needs >= MIN_DISTINCT_CLAIMS distinct claims with an
 * arrived part of that kind; ranked longest-wait first, capped at
 * MAX_PART_WAIT_ROWS.
 */
function partWaitBreakdown(visibleClaims: readonly ClaimRow[]): StatsPartWaitRow[] {
  // claimId -> partId -> that claim's wait samples for that part.
  const perClaim = new Map<string, Map<string, number[]>>();
  for (const claim of visibleClaims) {
    for (const part of claim.parts) {
      const days = completedWaitDays(part, claim);
      if (days === null) continue;
      let parts = perClaim.get(claim.id);
      if (parts === undefined) {
        parts = new Map<string, number[]>();
        perClaim.set(claim.id, parts);
      }
      const samples = parts.get(part.partId);
      if (samples === undefined) parts.set(part.partId, [days]);
      else samples.push(days);
    }
  }
  // partId -> one sample per contributing claim (the claim's own median).
  const perPart = new Map<string, number[]>();
  for (const parts of perClaim.values()) {
    for (const [partId, samples] of parts) {
      const one = median(samples);
      if (one === null) continue; // unreachable: samples is non-empty
      const all = perPart.get(partId);
      if (all === undefined) perPart.set(partId, [one]);
      else all.push(one);
    }
  }
  const rows: StatsPartWaitRow[] = [];
  for (const [partId, samples] of perPart) {
    if (samples.length < MIN_DISTINCT_CLAIMS) continue;
    const medianWaitDays = median(samples);
    if (medianWaitDays === null) continue;
    const claims = roundCount5(samples.length);
    if (claims === null) continue; // unreachable past the gate
    rows.push({ partId, medianWaitDays, claims });
  }
  rows.sort((a, b) => b.medianWaitDays - a.medianWaitDays || b.claims - a.claims);
  return rows.slice(0, MAX_PART_WAIT_ROWS);
}

/**
 * Shortage board: parts owners are STILL waiting for, right now.
 *
 * A part is waiting when it has no arrival date AND its repair is not
 * finished (a finished repair has no waiting parts, even if the arrival was
 * never recorded). "Now" is each owner's last report: nothing here guesses
 * what happened since. One sample per claim per part (its longest-running
 * wait of that kind), median + rounded count, >= 5 distinct claims to
 * publish — the same gates as every other breakdown. pastExpectedShare
 * needs its own >= 5 claims WITH a Tesla expected date, so a share is never
 * computed from a handful of dates.
 */
function waitingBreakdown(visibleClaims: readonly ClaimRow[], today: string): StatsWaitingRow[] {
  // partId -> claimId -> that claim's longest wait for this part, and the
  // Tesla expected date for that same part.
  const perPart = new Map<string, Map<string, { days: number; expected: string | null }>>();
  for (const claim of visibleClaims) {
    if (claim.completedDate !== null) continue;
    for (const part of claim.parts) {
      if (part.arrivedDate != null) continue;
      const days = Math.max(0, daysBetween(waitStart(part, claim), today));
      let claims = perPart.get(part.partId);
      if (claims === undefined) {
        claims = new Map();
        perPart.set(part.partId, claims);
      }
      const seen = claims.get(claim.id);
      if (seen === undefined || days > seen.days) {
        claims.set(claim.id, { days, expected: part.expectedArrivalDate ?? null });
      }
    }
  }
  const rows: StatsWaitingRow[] = [];
  for (const [partId, claims] of perPart) {
    if (claims.size < MIN_DISTINCT_CLAIMS) continue;
    const samples = [...claims.values()];
    const medianWaitingDays = median(samples.map((s) => s.days));
    const waitingClaims = roundCount5(samples.length);
    if (medianWaitingDays === null || waitingClaims === null) continue;
    const withDate = samples.filter((s) => s.expected !== null);
    const past = withDate.filter((s) => (s.expected as string) < today).length;
    rows.push({
      partId,
      waitingClaims,
      medianWaitingDays,
      pastExpectedShare:
        withDate.length >= MIN_DISTINCT_CLAIMS
          ? Math.round((past / withDate.length) * 100)
          : null,
    });
  }
  rows.sort((a, b) => b.medianWaitingDays - a.medianWaitingDays || b.waitingClaims - a.waitingClaims);
  return rows.slice(0, MAX_PART_WAIT_ROWS);
}

/**
 * Per-dimension ranking (model / claim reason) with the SAME privacy gates
 * as the part ranking, applied PER METRIC: each published median needs
 * >= MIN_DISTINCT_CLAIMS distinct claims behind it (arrived parts for the
 * part-wait sample, completed claims for the repair sample). One sample per
 * claim — a claim's own part-wait contribution is the median of its arrived
 * parts — so no single claim can weight a dimension. Canonical ids only;
 * free text (reasonOther) is never published. Ranked longest repair first
 * (nulls last), then longest part wait, then id — the caller renders
 * whichever metric it charts.
 *
 * `partFilter` (default: every part) narrows the part-wait sample to parts
 * it accepts — used for the per-part-category model ranking, where a claim
 * must contribute ITS WAIT FOR THAT PART KIND, not for its parts in general.
 * The repair sample is always the whole claim.
 */
function dimensionRows(
  visibleClaims: readonly ClaimRow[],
  keyOf: (claim: ClaimRow) => string,
  partFilter: (part: Part) => boolean = () => true,
): StatsDimensionRow[] {
  const samples = new Map<string, { partWaits: number[]; repairs: number[] }>();
  for (const claim of visibleClaims) {
    const key = keyOf(claim);
    let s = samples.get(key);
    if (s === undefined) {
      s = { partWaits: [], repairs: [] };
      samples.set(key, s);
    }
    const pairDays: number[] = [];
    for (const part of claim.parts) {
      if (!partFilter(part)) continue;
      const days = completedWaitDays(part, claim);
      if (days !== null) pairDays.push(days);
    }
    const one = median(pairDays);
    if (one !== null) s.partWaits.push(one);
    if (claim.completedDate !== null) {
      s.repairs.push(daysBetween(claim.submittedDate, claim.completedDate));
    }
  }
  const rows: StatsDimensionRow[] = [];
  for (const [id, s] of samples) {
    if (s.partWaits.length < MIN_DISTINCT_CLAIMS && s.repairs.length < MIN_DISTINCT_CLAIMS) {
      continue;
    }
    const publish = (vals: number[]): { median: number | null; claims: number | null } => {
      if (vals.length < MIN_DISTINCT_CLAIMS) return { median: null, claims: null };
      return { median: median(vals), claims: roundCount5(vals.length) };
    };
    const pw = publish(s.partWaits);
    const rp = publish(s.repairs);
    rows.push({
      id,
      medianPartWaitDays: pw.median,
      medianPartWaitClaims: pw.claims,
      medianRepairDays: rp.median,
      medianRepairClaims: rp.claims,
    });
  }
  rows.sort(
    (a, b) =>
      (b.medianRepairDays ?? -1) - (a.medianRepairDays ?? -1) ||
      (b.medianPartWaitDays ?? -1) - (a.medianPartWaitDays ?? -1) ||
      a.id.localeCompare(b.id),
  );
  return rows;
}

/**
 * Per-SHOP breakdown (issue #6): VERIFIED shops only.
 *
 * Claims whose shop is "other / not sure" carry no shop id and are skipped
 * before anything is counted — their typed text is not even read here. A
 * stored shop id that is not on the verified list any more (a shop removed
 * from the seed) is skipped as well: canonical, currently verified ids only.
 * Per shop: the two medians (the same engine as the model/reason ranking,
 * keyed by the shop), repair/part-wait medians per model, and the shop's own
 * waiting-parts board — every figure gated independently on
 * >= MIN_DISTINCT_CLAIMS distinct claims. A shop with nothing past the gates
 * produces no row at all. No totals are published (see StatsShopRow).
 */
function shopBreakdown(visibleClaims: readonly ClaimRow[], today: string): StatsShopRow[] {
  const perShop = new Map<string, ClaimRow[]>();
  for (const claim of visibleClaims) {
    if (claim.shopId === null || !AUTHORIZED_SHOP_IDS.has(claim.shopId)) continue;
    const claims = perShop.get(claim.shopId);
    if (claims === undefined) perShop.set(claim.shopId, [claim]);
    else claims.push(claim);
  }
  const rows: StatsShopRow[] = [];
  for (const [shopId, claims] of perShop) {
    // No row from the ranking engine = neither median clears the gate (a
    // shop whose claims are all still waiting, say); the shop can still
    // publish its waiting board, so start from "both withheld".
    const [own] = dimensionRows(claims, () => shopId);
    const medians = {
      medianPartWaitDays: own?.medianPartWaitDays ?? null,
      medianPartWaitClaims: own?.medianPartWaitClaims ?? null,
      medianRepairDays: own?.medianRepairDays ?? null,
      medianRepairClaims: own?.medianRepairClaims ?? null,
    };
    const models = dimensionRows(claims, (c) => c.model);
    const waiting = waitingBreakdown(claims, today);
    const nothingPublished =
      medians.medianPartWaitDays === null &&
      medians.medianRepairDays === null &&
      models.length === 0 &&
      waiting.length === 0;
    if (nothingPublished) continue;
    // Field by field (never a spread): the engine's `id` key must not ride along.
    rows.push({
      shopId,
      medianPartWaitDays: medians.medianPartWaitDays,
      medianPartWaitClaims: medians.medianPartWaitClaims,
      medianRepairDays: medians.medianRepairDays,
      medianRepairClaims: medians.medianRepairClaims,
      models,
      waiting,
    });
  }
  // Verified-list order (stable, editorial), not a data-dependent one.
  return rows.sort((a, b) => [...AUTHORIZED_SHOP_IDS].indexOf(a.shopId) - [...AUTHORIZED_SHOP_IDS].indexOf(b.shopId));
}

/**
 * Per-PART-category model ranking (issue #6). For each canonical part id
 * (PART_IDS only — partOther/partSku free text is never a key), the claims
 * that report that part are ranked by model through the same engine, with
 * the part-wait sample restricted to parts of that kind. Only parts with at
 * least one model row past the gates are returned; the part's own overall
 * figures are NOT repeated here (they live in partWait / waiting).
 */
function partModelsBreakdown(visibleClaims: readonly ClaimRow[]): StatsPartModelsRow[] {
  const perPart = new Map<string, ClaimRow[]>();
  for (const claim of visibleClaims) {
    for (const partId of new Set(claim.parts.map((p) => p.partId))) {
      if (!PART_IDS.has(partId)) continue;
      const claims = perPart.get(partId);
      if (claims === undefined) perPart.set(partId, [claim]);
      else claims.push(claim);
    }
  }
  const rows: StatsPartModelsRow[] = [];
  for (const [partId, claims] of perPart) {
    const models = dimensionRows(claims, (c) => c.model, (part) => part.partId === partId);
    if (models.length === 0) continue;
    rows.push({ partId, models });
  }
  return rows;
}

/**
 * Gated implementation served by GET /api/stats ONLY when STATS_ENABLED=true
 * (dev/experiment opt-in; default stays emptyStats()).
 * Rules: hidden claims are pre-filtered by callers; each metric needs
 * >= MIN_DISTINCT_CLAIMS distinct claims in its underlying sample including
 * completed subsets; ongoing+completed publish only together (they sum to
 * total, so one-sided publication leaks via subtraction); unknown dates are
 * excluded from medians, never zeroed; every breakdown applies the same
 * distinct-claim gate per row.
 *
 * `today` (yyyy-mm-dd) is the "now" of the shortage board; injectable so
 * the gates can be tested against fixed dates.
 */
export function computeStats(
  visibleClaims: readonly ClaimRow[],
  today: string = utcToday(),
): StatsResponse {
  const total = visibleClaims.length;
  const completed = visibleClaims.filter((c) => c.completedDate !== null);
  const ongoing = total - completed.length;

  const waitSamples: number[] = [];
  const claimsWithWaitSample = new Set<string>();
  const claimsWithParts = new Set<string>();
  // Every reported part is a requested part: the clock starts at the claim
  // even without an explicit order date, so no part is "not ordered".
  let partCount = 0;
  const claimsWithArrivedPart = new Set<string>();
  let arrivedPartCount = 0;
  for (const claim of visibleClaims) {
    for (const part of claim.parts) {
      partCount++;
      claimsWithParts.add(claim.id);
      if (part.arrivedDate != null) {
        arrivedPartCount++;
        claimsWithArrivedPart.add(claim.id);
      }
      const days = completedWaitDays(part, claim);
      if (days !== null) {
        waitSamples.push(days);
        claimsWithWaitSample.add(claim.id);
      }
    }
  }

  const waitMedian = median(waitSamples);
  const repairMedian = median(
    completed.map((c) => daysBetween(c.submittedDate, c.completedDate as string)),
  );

  // Loaner insight (LOANER_ELIGIBLE_WAIT_DAYS rule): eligible = the claim's
  // longest known complete part wait is >= the threshold; answered-only
  // denominator ("not sure" stays out of both sides); >=5 distinct answered
  // claims to publish. Unmeasurable claims (no completed wait) are excluded
  // entirely — they are neither eligible nor ineligible.
  let loanerAnsweredCount = 0;
  let loanerYesCount = 0;
  for (const claim of visibleClaims) {
    const eligible = claim.parts.some((p) => {
      const days = completedWaitDays(p, claim);
      return days !== null && days >= LOANER_ELIGIBLE_WAIT_DAYS;
    });
    if (!eligible || claim.loanerCar === null) continue;
    loanerAnsweredCount += 1;
    if (claim.loanerCar) loanerYesCount += 1;
  }

  // Kept-or-slipped: parts with BOTH a Tesla expected date and an actual
  // arrival. Slip = arrival − expected (0 = on the day, + = late, − = early).
  const slipSamples: number[] = [];
  const slipClaims = new Set<string>();
  for (const claim of visibleClaims) {
    for (const part of claim.parts) {
      // Stored parts predating the field carry no key at all: read as unknown.
      const expected = part.expectedArrivalDate ?? null;
      const arrived = part.arrivedDate ?? null;
      if (expected === null || arrived === null) continue;
      slipSamples.push(daysBetween(expected, arrived));
      slipClaims.add(claim.id);
    }
  }

  const bothOk = completed.length >= MIN_DISTINCT_CLAIMS && ongoing >= MIN_DISTINCT_CLAIMS;
  const summary: StatsSummary = {
    claimsTotal: roundCount5(total),
    ongoingClaims: bothOk ? roundCount5(ongoing) : null,
    completedClaims: bothOk ? roundCount5(completed.length) : null,
    partsOrdered: claimsWithParts.size >= MIN_DISTINCT_CLAIMS ? roundCount5(partCount) : null,
    partsArrived:
      claimsWithArrivedPart.size >= MIN_DISTINCT_CLAIMS ? roundCount5(arrivedPartCount) : null,
    medianPartWaitDays:
      claimsWithWaitSample.size >= MIN_DISTINCT_CLAIMS && waitMedian !== null ? waitMedian : null,
    medianPartWaitSample: null,
    medianRepairDays:
      completed.length >= MIN_DISTINCT_CLAIMS && repairMedian !== null ? repairMedian : null,
    medianRepairSample: null,
    loanerYesShare: null,
    loanerAnswered: null,
    loanerYes: null,
    expectedKeptShare: null,
    medianSlipDays: null,
  };
  // Sample sizes are COUNTS, so they are rounded to the nearest 5 exactly
  // like every other published count: an exact "n = 6" under a median would
  // hand a watcher the precise number of people behind it.
  summary.medianPartWaitSample =
    summary.medianPartWaitDays === null ? null : roundCount5(claimsWithWaitSample.size);
  summary.medianRepairSample =
    summary.medianRepairDays === null ? null : roundCount5(completed.length);
  if (loanerAnsweredCount >= MIN_DISTINCT_CLAIMS) {
    summary.loanerYesShare = Math.round((loanerYesCount / loanerAnsweredCount) * 100);
    summary.loanerAnswered = roundCount5(loanerAnsweredCount);
    summary.loanerYes = roundCount5(loanerYesCount);
  }
  if (slipClaims.size >= MIN_DISTINCT_CLAIMS) {
    const kept = slipSamples.filter((d) => d <= 0).length;
    summary.expectedKeptShare = Math.round((kept / slipSamples.length) * 100);
    summary.medianSlipDays = median(slipSamples);
  }

  const nothingPublished = Object.values(summary).every((v) => v === null);
  const partWait = partWaitBreakdown(visibleClaims);
  const waiting = waitingBreakdown(visibleClaims, today);
  const models = dimensionRows(visibleClaims, (c) => c.model);
  const reasons = dimensionRows(visibleClaims, (c) => c.reasonId);
  const shops = shopBreakdown(visibleClaims, today);
  const partModels = partModelsBreakdown(visibleClaims);

  // Note must match the status: the empty-state refusal copy ("temporarily
  // unavailable") is wrong alongside status "ok" — when data IS published,
  // state the honest scope instead (dev mock seed / enabled deployment).
  return {
    status: nothingPublished ? "insufficient_data" : "ok",
    summary,
    breakdowns:
      partWait.length > 0 ||
      waiting.length > 0 ||
      models.length > 0 ||
      reasons.length > 0 ||
      shops.length > 0 ||
      partModels.length > 0
        ? { partWait, waiting, models, reasons, shops, partModels }
        : null,
    note: nothingPublished
      ? emptyStats().note
      : {
          en: "Statistics computed over all currently visible (non-hidden) claims. Counts are rounded to the nearest 5 and medians are published only at 5+ distinct claims per metric; unknown dates are excluded, never counted as zero. Only parts people had to wait for are reported, so wait figures never include in-stock parts. The waiting board reflects each owner's last report: a part counts as waiting until its arrival or the repair's completion is recorded. \"On time\" compares the actual arrival with the delivery date Tesla showed. Loaner share counts only claims whose longest known part wait is 30+ days and whose owner answered the loaner question (\"not sure\" excluded from both sides).",
          th: "สถิติคำนวณจากเคลมที่มองเห็นได้ทั้งหมด (ไม่รวมเคลมที่ถูกซ่อน) จำนวนปัดเป็นหลัก 5 และมัธยฐานแสดงเมื่อมีอย่างน้อย 5 เคลม วันที่ไม่ทราบจะไม่ถูกนับเป็นศูนย์ มีการรายงานเฉพาะอะไหล่ที่ต้องรอเท่านั้น ตัวเลขเวลารอจึงไม่รวมอะไหล่ที่มีพร้อมส่ง ตารางกำลังรอสะท้อนรายงานล่าสุดของแต่ละเจ้าของ: อะไหล่จะนับว่ากำลังรอจนกว่าจะบันทึกวันมาถึงหรือบันทึกว่าซ่อมเสร็จ \"มาตามกำหนด\" เทียบวันมาถึงจริงกับวันจัดส่งที่ Tesla แสดงไว้ ส่วนรถสำรอง: นับเฉพาะเคลมที่รออะไหล่ยาวนานที่สุดตั้งแต่ 30 วันขึ้นไป และเจ้าของตอบคำถามรถสำรองแล้ว (ตอบ \"ยังไม่ทราบ\" จะไม่ถูกนับทั้งสองฝั่ง)",
        },
  };
}
