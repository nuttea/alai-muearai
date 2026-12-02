/**
 * Shared API types — the contract between frontend and worker.
 * The frontend imports from here; keep shapes in sync with docs/api.md.
 *
 * Tags: types, contract
 * Model: glm-5.3-flash (ZCode)
 * Related: docs/api.md, src/worker/index.ts, tests/worker
 */

export type ModelId = "model3" | "modely" | "models" | "modelx" | "cybertruck" | "other";

/**
 * Drivability during the repair (migration 0006). null = not answered /
 * unknown — the same unknown-is-null discipline as loanerCar; null is NEVER
 * read as "drivable". Consumed by the owner's private cost-of-no-car
 * estimate on the claim detail page; never published in public stats.
 */
export type CarUsable = "drivable" | "not_drivable" | "parked_at_service";

export interface Label {
  th: string;
  en: string;
}

export interface MetaItem extends Label {
  id: string;
}

export type ShopKind = "service" | "body" | "service+body";

/**
 * How a listed shop was verified (src/worker/shops.ts):
 *   "tesla"             - read off Tesla's own Find Us list;
 *   "tesla-extract"     - the same list, via a search-engine extract;
 *   "operator-declared" - the operator states it is a Tesla Approved Body
 *                         Shop; corroborated, NOT confirmed on Tesla's list.
 */
export type ShopVerification = "tesla" | "tesla-extract" | "operator-declared";

/** One entry of the curated shop list in /api/meta. */
export interface MetaShop {
  id: string;
  /** English only (Tesla publishes no Thai names): nameTh equals nameEn. */
  nameTh: string;
  nameEn: string;
  kind: ShopKind;
  verification: ShopVerification;
  /**
   * Canonical province id, or null when the province is only a guess and
   * must not be shown as fact.
   */
  province: string | null;
  /** The page the entry was read on. */
  sourceUrl: string;
  /** ISO date (yyyy-mm-dd) the source was read. */
  checkedOn: string;
}

export interface MetaResponse {
  models: MetaItem[];
  categories: MetaItem[];
  parts: MetaItem[];
  provinces: MetaItem[];
  /**
   * Google OAuth web client id for Google Identity Services, or null when the
   * Worker has no valid client id configured (sign-in must be disabled then).
   * Never a placeholder value.
   */
  googleClientId: string | null;
  /**
   * Cloudflare Turnstile site key for guest account create/recover, or null
   * when verification is not fully configured (guest auth MUST be disabled
   * in the UI then — the endpoints fail closed regardless).
   */
  turnstileSiteKey: string | null;
  /**
   * The curated list in src/worker/shops.ts: Tesla's own locations AND
   * operator-declared body shops - each entry says which, through `kind` and
   * `verification`. "Other / not sure" shop text is never a shop and never
   * appears.
   */
  shops: MetaShop[];
  /** True only while every listed shop is covered by a cited source. */
  shopsSourceChecked: boolean;
  /**
   * How many days a sign-in lasts on a device before the recovery key (or
   * Google) is needed again. Published so the UI can say when that will be.
   */
  sessionTtlDays: number;
  other: { reasonId: "other"; partId: "other"; modelId: "other"; shopOther: true };
}

export interface PartInput {
  /**
   * Stable id of this part inside its claim (8 hex chars), assigned by the
   * worker on first write and preserved across edits. Lets the targeted
   * part-date endpoint address a part by identity instead of by its position
   * in the array, which another tab could have changed. Clients send it back
   * as received; anything else is ignored. Absent on rows written before it
   * existed until the claim is next saved.
   */
  id?: string | null;
  partId: string;
  partOther: string | null;
  /**
   * "YYYY-MM-DD" or null when unknown. OPTIONAL OVERRIDE of the wait clock:
   * the part's wait is counted from this date when given, otherwise from the
   * claim's start date (GLOSSARY "Part wait"). Tesla's claim screen shows no
   * per-part order date, so most parts carry null here.
   */
  orderedDate: string | null;
  /** Actual arrival date, "YYYY-MM-DD" or null while the part is still waiting. */
  arrivedDate: string | null;
  /**
   * Tesla's own estimated delivery date for this part, as shown on the
   * owner's claim-status screen ("Delivery Date (Estimated)"). An ESTIMATE,
   * never the actual arrival: it may lie in the future, or already in the
   * past (the part is then overdue). Never used to measure a wait — only to
   * flag parts still waiting past the date Tesla gave, and to compare
   * against the actual arrival once known. Optional on input; absent
   * normalizes to null. Lives inside parts_json (no migration).
   */
  expectedArrivalDate?: string | null;
  /**
   * Private free-text description of the part (e.g. damage detail, supplier
   * note). Never included in public payloads. Optional on input for backward
   * compatibility with pre-existing claims; the worker normalizes absent
   * values to null on every write and in every DTO.
   */
  partDescription?: string | null;
  /**
   * Private generic Tesla part SKU (free-form part number, NOT validated
   * against a Tesla catalog). Conservatively rejected when the value looks
   * like a VIN or a shipment tracking number. Never included in public
   * payloads. Optional on input for backward compatibility with pre-existing
   * claims; the worker normalizes absent values to null on every write and
   * in every DTO.
   */
  partSku?: string | null;
}

export interface ClaimInput {
  model: ModelId;
  /**
   * Thai province id from /api/meta, or null when not provided. Optional by
   * design: province feeds no current public insight, so requiring it only
   * blocked claim entry (migration 0005). NULL is never fabricated.
   */
  province: string | null;
  shopId: string | null;
  shopOther: string | null;
  reasonId: string;
  reasonOther: string | null;
  incidentDate: string | null;
  /** Date the claim was submitted. Required. */
  submittedDate: string;
  /** Null = repair ongoing. */
  completedDate: string | null;
  /**
   * Tri-state: whether the shop provided a loaner car during the repair.
   * null = unanswered/unknown (incl. every pre-existing claim), false = no,
   * true = yes. Optional on input for backward compatibility with legacy
   * clients; the worker normalizes absent values to null on every write and
   * in every DTO. Never coerced: null is NOT read as "no".
   */
  loanerCar?: boolean | null;
  /**
   * Drivability during the repair: was the car still usable, undrivable, or
   * left parked at the Tesla service center while waiting for parts?
   * Optional on input for backward compatibility; the worker normalizes
   * absent values to null on every write and in every DTO. Never coerced.
   */
  carUsable?: CarUsable | null;
  /** At least one part. Replaced wholesale on PATCH. */
  parts: PartInput[];
  /** Private. Never included in public payloads. */
  notes: string | null;
}

export interface ClaimDTO extends ClaimInput {
  /** Always present in DTOs: absent input normalizes to null. */
  loanerCar: boolean | null;
  /** Always present in DTOs: absent input normalizes to null. */
  carUsable: CarUsable | null;
  id: string;
  status: "ongoing" | "completed";
  createdAt: string;
  updatedAt: string;
  /**
   * Hidden from public statistics by a moderator. Owner-visible so the owner
   * sees the status (the claim stays theirs to edit or delete). Never in any
   * public payload.
   */
  isHidden: boolean;
}

export interface ClaimAdminDTO extends ClaimDTO {
  userId: string;
}

/** One append-only moderation_log entry (admin-only read). */
export interface ModerationLogEntryDTO {
  id: number;
  action: "hide" | "unhide";
  /** The acting moderator's email — operator data, never public. */
  actorEmail: string;
  note: string;
  createdAt: string;
}

export type IdentityType = "google" | "guest";

export interface UserDTO {
  id: string;
  /** Principal type. Guest and Google accounts are separate; no linking. */
  identity: IdentityType;
  /**
   * Google account email. ALWAYS null for guests — guests have no email
   * anywhere; there are no placeholder addresses.
   */
  email: string | null;
  name: string | null;
  /** True only for Google sessions whose email is in ADMIN_EMAILS. */
  isAdmin: boolean;
}

export interface AuthResponse {
  user: UserDTO;
  /** Echo of the csrf cookie value; send in X-CSRF-Token on mutating calls. */
  csrfToken: string;
}

/**
 * Guest account create / key rotate: the recovery key is returned exactly
 * ONCE (never retrievable again, never stored in plaintext) and MUST be
 * shown to the user with a confirmation step before dismissal.
 */
export interface GuestAuthResponse extends AuthResponse {
  recoveryKey: string;
}

export interface MeResponse {
  user: UserDTO | null;
  /** Present when a csrf cookie was issued/refreshed with this response. */
  csrfToken: string | null;
}

export interface StatsSummary {
  claimsTotal: number | null;
  ongoingClaims: number | null;
  completedClaims: number | null;
  partsOrdered: number | null;
  partsArrived: number | null;
  medianPartWaitDays: number | null;
  medianPartWaitSample: number | null;
  medianRepairDays: number | null;
  medianRepairSample: number | null;
  /**
   * Loaner insight (product rule, 2026-11): among claims whose longest
   * known part wait is >= 30 days, the share whose owner answered the
   * loaner question with "yes". Published only at >= 5 distinct ANSWERED
   * eligible claims; "not sure" answers are excluded from numerator and
   * denominator alike. All three fields publish together or not at all.
   */
  loanerYesShare: number | null;
  /** Eligible answered claims behind the share, rounded to the nearest 5. */
  loanerAnswered: number | null;
  /** Eligible claims answering "yes", rounded to the nearest 5. */
  loanerYes: number | null;
  /**
   * Kept-or-slipped (parts that have a Tesla expected date AND an actual
   * arrival): share that arrived on or before Tesla's date. Published only
   * at >= 5 distinct claims; publishes together with medianSlipDays.
   */
  expectedKeptShare: number | null;
  /**
   * Median actual-arrival minus Tesla-expected date, in whole days, over the
   * same sample: 0 = on the day, positive = late, negative = early.
   */
  medianSlipDays: number | null;
}

/**
 * One published row of the shortage board: a part that owners are still
 * waiting for RIGHT NOW. "Waiting" is each owner's last report — a part
 * counts until its arrival or the repair's completion is recorded. Grouped
 * by canonical partId only, like every public breakdown.
 */
export interface StatsWaitingRow {
  /** Canonical part id from /api/meta (e.g. "battery", "other"). */
  partId: string;
  /** Distinct claims with this part still waiting, rounded to the nearest 5. */
  waitingClaims: number;
  /** Median days those claims have waited so far (clock start → today). */
  medianWaitingDays: number;
  /**
   * Share of those claims whose Tesla expected date has already passed,
   * or null when fewer than 5 of them have an expected date.
   */
  pastExpectedShare: number | null;
}

/**
 * One published row of the per-part wait ranking. Free-text part
 * descriptions (partOther/partSku) are NEVER published — rows group by the
 * canonical partId only, and "other" lumps every free-text entry together.
 */
export interface StatsPartWaitRow {
  /** Canonical part id from /api/meta (e.g. "bumper", "other"). */
  partId: string;
  /** Median wait (clock start → actual arrival) in whole days; medians only, never averages. */
  medianWaitDays: number;
  /** Distinct claims behind the median, rounded to the nearest 5. */
  claims: number;
}

/**
 * One published row of a per-dimension ranking (model or claim reason).
 * Free-text inputs (reasonOther) are NEVER published — rows group by the
 * canonical ids only, and "other" lumps every free-text entry together.
 * The two metrics gate INDEPENDENTLY: a row can publish a part-wait median
 * while its repair median stays hidden, and vice versa.
 */
export interface StatsDimensionRow {
  /** Canonical id from /api/meta (e.g. "modely", "water-damage", "other"). */
  id: string;
  /** Median part wait (clock start → arrival) in whole days; null when under the gate. */
  medianPartWaitDays: number | null;
  /** Distinct claims behind the part-wait median, rounded to the nearest 5. */
  medianPartWaitClaims: number | null;
  /** Median submitted→completed duration in whole days; null under the gate. */
  medianRepairDays: number | null;
  /** Distinct completed claims behind the repair median, rounded to 5. */
  medianRepairClaims: number | null;
}

/**
 * One published row of the per-SHOP breakdown (issue #6): VERIFIED shops
 * only, keyed by canonical shopId from /api/meta. A claim whose shop is
 * "other / not sure" (shop_id NULL) never reaches any row here.
 * Deliberately NO shop total/ongoing/completed counts: with the global
 * summary published, shop totals would subtract to the number of
 * "other / not sure" claims. Only per-metric medians (each with its own
 * rounded sample) and the gated boards are published; every figure gates
 * independently on >= 5 distinct claims, exactly like every other breakdown.
 */
export interface StatsShopRow {
  /** Canonical shop id from /api/meta.shops. */
  shopId: string;
  /** Median part wait (clock start -> arrival), whole days; null under the gate. */
  medianPartWaitDays: number | null;
  /** Distinct claims behind that median, rounded to the nearest 5. */
  medianPartWaitClaims: number | null;
  /** Median repair duration (claim start -> completion); null under the gate. */
  medianRepairDays: number | null;
  /** Distinct completed claims behind that median, rounded to the nearest 5. */
  medianRepairClaims: number | null;
  /** Repair medians per model at this shop; rows publish only past the gate. */
  models: StatsDimensionRow[];
  /** Parts owners at this shop are STILL waiting for; same gates as the global board. */
  waiting: StatsWaitingRow[];
}

/**
 * Per-model ranking inside ONE part category (issue #6): for each model,
 * the median completed wait of THAT part kind (and the claim's repair
 * duration), each gated independently on >= 5 distinct claims. The part's
 * own overall figures stay in partWait / waiting; this row only adds the
 * model split, so nothing is published twice.
 */
export interface StatsPartModelsRow {
  /** Canonical part id from /api/meta. */
  partId: string;
  /** Model rows (id = canonical model id); empty rows are never published. */
  models: StatsDimensionRow[];
}

export interface StatsBreakdowns {
  /**
   * Parts ranked by median COMPLETED wait, longest first. Each row needs ≥5
   * distinct claims whose part has arrived; at most 10 rows are published.
   */
  partWait: StatsPartWaitRow[];
  /**
   * Shortage board: parts owners are still waiting for, longest median wait
   * first. Each row needs ≥5 distinct waiting claims; at most 10 rows.
   */
  waiting: StatsWaitingRow[];
  /**
   * Per-model rows ranked by repair duration (longest first); same gates as
   * partWait, applied per metric. Empty when nothing clears the gates.
   */
  models: StatsDimensionRow[];
  /**
   * Per-claim-reason rows ranked by repair duration (longest first); same
   * gates per metric. Empty when nothing clears the gates.
   */
  reasons: StatsDimensionRow[];
  /**
   * Per-verified-shop rows (issue #6). Shops with nothing past the gates are
   * simply absent — absence means "not enough data", never zero. Empty when
   * no shop clears any gate.
   */
  shops: StatsShopRow[];
  /**
   * Per-part-category model rankings (issue #6); only parts with at least
   * one published model row appear. Empty when nothing clears the gates.
   */
  partModels: StatsPartModelsRow[];
}

export interface StatsResponse {
  status: "ok" | "insufficient_data";
  /**
   * "off" = statistics are not published AT ALL in this environment (the
   * STATS_ENABLED gate is closed); absent otherwise. Distinct from
   * `status: "insufficient_data"`, which means they are published but this
   * figure is withheld for too few claims. The UI must not tell an owner to
   * "add the first case" when publication is simply off.
   */
  publication?: "off" | "on";
  summary: StatsSummary;
  /**
   * Per-part wait ranking, served ONLY under the same STATS_ENABLED gate as
   * the summary (dev/experiment opt-in; the production default refuses all
   * stats). Null when stats are disabled or no part clears the gates.
   */
  breakdowns: StatsBreakdowns | null;
  note: { en: string; th: string };
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
