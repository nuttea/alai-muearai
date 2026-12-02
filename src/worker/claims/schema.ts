/**
 * Claim input validation.
 *
 * Unknown dates are null and are NEVER coerced to zero or epoch. Chronology
 * is enforced only where the product rules require it: a part's order date
 * must not be after its arrival date, and a claim's completion must not be
 * before its submission. No other cross-date assumptions are imposed.
 * loanerCar follows the same unknown-is-null discipline: absent input
 * normalizes to null, and only real booleans are accepted (no truthy
 * coercion — junk values are rejected with invalid_loaner_car).
 *
 * Server-boundary privacy: part fields (partSku, partDescription, partOther)
 * are scanned for obvious VINs / shipment tracking numbers — including
 * OCR-style label+spacing forms like "VIN: 5YJ 3E1 EA7 KF3 17642" — before
 * anything is stored. Rejection is deliberately conservative (see the
 * rejection block below); the errors are actionable so users can rephrase.
 *
 * Tags: validation, claims, privacy
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/claims/service.ts, src/worker/meta.ts, tests/worker/claims.test.ts
 */

import type { ClaimInput, PartInput } from "../../shared/api";
import { AUTHORIZED_SHOP_IDS, CATEGORY_IDS, MODEL_IDS, PART_IDS, PROVINCE_IDS } from "../meta";
import { HttpError } from "../http";


const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Tolerance for clock/timezone skew: dates up to tomorrow (UTC) are accepted. */
const FUTURE_TOLERANCE_MS = 36 * 3600 * 1000;

// Part fields (partSku, partDescription, partOther) are GENERIC: none of them
// is ever proof of identity or shipment, so obvious VINs and tracking numbers
// are rejected before storage. Beyond the whole-value checks (which partSku
// always had), OCR text pasted from registration papers or shipping labels
// keeps LABELS and GROUPING — "VIN:5YJ3E1EA7KF317642", "Tracking:123456789012",
// "VIN 5YJ 3E1 EA7 KF3 17642" — so the scan also looks inside free text.
// Slash-separated runs are the same attack (review finding: OCR reads the
// laser-etched VIN's line breaks as slashes — "VIN: 5YJ/ 3E1/ EA7/
// KF3/17642"), so "/" is a group separator everywhere below too.
// Cautiousness guards keep ordinary descriptions and generic SKUs safe:
// - A labeled VIN must compact to 17 characters ending in >=5 digits (the
//   sequential-number portion every VIN carries), so prose after a stray
//   "vin" label ("vin: this car was damaged") cannot match.
// - A labeled tracking number must be >=10 pure digits, so dates
//   ("tracking: 20260115" = 8 digits) stay well below the threshold.
// - An UNLABELED 17-character token must carry >=2 digits (a real VIN has
//   >=6), so squeezed words like "frontbumpercover2" pass.
// - An unlabeled grouped run ("5YJ 3E1 EA7 KF3 17642") needs an all-digit
//   tail group plus another digit-bearing group, so "floor mat set 123456"
//   is accepted.
// False rejections remain preferable to a stored VIN — this is deliberate
// conservatism, not validation against a Tesla catalog.
const SKU_COMPACT_RE = /[\s\-/]/g;
const SKU_LIKE_VIN_RE = /^[A-Z0-9]{17}$/;
const SKU_LIKE_UPS_RE = /^1Z[0-9A-Z]{6,}$/;
const SKU_LIKE_TRACKING_RE = /^\d{10,}$/;
const VIN_HEAD_TRAILING_DIGITS_RE = /\d{5}$/;
/** Unlabeled 17-char token (digit count checked separately for prose safety). */
const BARE_VIN_TOKEN_RE = /\b[A-Z0-9]{17}\b/gi;
/** Unlabeled spaced/dashed/slashed run ("5YJ 3E1 EA7 KF3 17642",
 *  "5YJ/3E1/EA7/KF3/17642"); shape checked after. */
const BARE_GROUPED_VIN_RE = /\b[A-Z0-9]{3,6}(?:[ \-\/][A-Z0-9]{3,6}){1,5}\b/gi;
const BARE_UPS_TOKEN_RE = /\b1Z[A-Z0-9]{6,}\b/i;
/** "vin"/OCR variants (v1n, v.i.n) or "chassis", optional no/number/id, separators, then a permissive token window shaped-checked afterwards. The (?:\b|(?=\d)) tail keeps "vinyl"/"vintage" prose out while still matching OCR-glued "VIN5YJ…". */
const LABELED_VIN_RE =
  /\b(?:v[.\s]*[i1l!|][.\s]*n|chassis)(?:\b|(?=\d))(?:\s*(?:no\.?|number|id))?[:#=\-*.\s]{0,8}([A-Z0-9][A-Z0-9\s\-/]{14,60})/gi;
/** Tracking/carrier labels followed immediately by a digit-run token
 *  (spaces, dashes or slashes as digit separators). */
const LABELED_TRACKING_RE =
  /\b(?:tracking|track|waybill|awb|consignment|ups|fedex|usps|dhl|ems)(?:\b|(?=\d))(?:\s*(?:no\.?|number|num|id))?[:#=\-*.\s]{0,8}(\d(?:[\s\-/]{0,3}\d){9,29})\b/gi;

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (y < 2008 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const ms = Date.UTC(y, m - 1, d);
  return new Date(ms).toISOString().slice(0, 10) === value;
}

export function isoDateToUtcMs(value: string): number {
  const [y, m, d] = value.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Whole-day difference to -> from, using UTC calendar dates. */
export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((isoDateToUtcMs(toIso) - isoDateToUtcMs(fromIso)) / 86400000);
}

function notFuture(iso: string, field: string): void {
  if (isoDateToUtcMs(iso) > Date.now() + FUTURE_TOLERANCE_MS) {
    throw new HttpError(400, "invalid_date", `${field} must not be in the future.`);
  }
}

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function requireString(value: unknown, field: string, maxLen: number): string {
  const v = cleanString(value);
  if (v === null) throw new HttpError(400, "missing_field", `${field} is required.`);
  if (v.length > maxLen) throw new HttpError(400, "field_too_long", `${field} is too long.`);
  return v;
}

function optionalBounded(value: unknown, field: string, maxLen: number): string | null {
  const v = cleanString(value);
  if (v === null) return null;
  if (v.length > maxLen) throw new HttpError(400, "field_too_long", `${field} is too long.`);
  return v;
}

function sensitiveIdentifierError(
  field: string,
  kind: "vin" | "tracking",
  code: string,
): HttpError {
  const message =
    kind === "vin"
      ? `${field} looks like a VIN. VINs must never be submitted — remove the vehicle code and describe the part itself instead.`
      : `${field} looks like a shipment tracking number, which is never stored. Remove the tracking number and describe the part or its delivery status in words instead.`;
  return new HttpError(400, code, message);
}

/**
 * Embedded-identifier scan shared by all part fields. Looks INSIDE free text
 * for OCR-style labeled or bare identifier tokens. Never fires on ordinary
 * prose (see the cautiousness guards above) or on generic part numbers,
 * which never reach any threshold below.
 */
function rejectEmbeddedIdentifiers(value: string, field: string, code: string): void {
  // Labeled OCR forms: "VIN:5YJ3E1EA7KF317642", "vin: 5yj 3e1 …", glued
  // "VIN5YJ3E1EA7KF317642", "chassis no …", "Tracking:123456789012".
  LABELED_VIN_RE.lastIndex = 0;
  for (let m = LABELED_VIN_RE.exec(value); m !== null; m = LABELED_VIN_RE.exec(value)) {
    const head = m[1].replace(SKU_COMPACT_RE, "").toUpperCase().slice(0, 17);
    if (head.length === 17 && VIN_HEAD_TRAILING_DIGITS_RE.test(head)) {
      throw sensitiveIdentifierError(field, "vin", code);
    }
  }
  LABELED_TRACKING_RE.lastIndex = 0;
  if (LABELED_TRACKING_RE.test(value)) {
    throw sensitiveIdentifierError(field, "tracking", code);
  }

  // Bare 17-character token ("…refs 5YJ3E1EA7KF317642 …"). Needs >=2
  // digits so squeezed prose words cannot trip it.
  BARE_VIN_TOKEN_RE.lastIndex = 0;
  for (let m = BARE_VIN_TOKEN_RE.exec(value); m !== null; m = BARE_VIN_TOKEN_RE.exec(value)) {
    if ((m[0].match(/\d/g) ?? []).length >= 2) {
      throw sensitiveIdentifierError(field, "vin", code);
    }
  }

  // Bare spaced/dashed/slashed group run compacting to exactly 17 with an
  // all-digit tail ("5YJ 3E1 EA7 KF3 17642", "5YJ3-E1EA7-KF317-642",
  // "5YJ/ 3E1/ EA7/ KF3/17642").
  BARE_GROUPED_VIN_RE.lastIndex = 0;
  for (let m = BARE_GROUPED_VIN_RE.exec(value); m !== null; m = BARE_GROUPED_VIN_RE.exec(value)) {
    const groups = m[0].toUpperCase().split(/[\s\-/]+/);
    const digitGroups = groups.filter((g) => /\d/.test(g)).length;
    if (
      groups.join("").length === 17 &&
      /\d$/.test(groups[groups.length - 1] ?? "") &&
      digitGroups >= 2
    ) {
      throw sensitiveIdentifierError(field, "vin", code);
    }
  }

  // Bare "1Z…" UPS token, mirroring the whole-value partSku rule (which
  // already rejects such part numbers as a false-rejection tradeoff).
  if (BARE_UPS_TOKEN_RE.test(value)) {
    throw sensitiveIdentifierError(field, "tracking", code);
  }
}

/**
 * partSku is an identifier-shaped field, so the strict whole-value rule
 * applies first: separators stripped, the ENTIRE value matching a VIN,
 * UPS tracking, or 10+-digit tracking shape is rejected (the rule partSku
 * always had). Embedded OCR labels/tokens are then scanned the same way as
 * the free-text fields.
 */
function rejectSensitiveSku(value: string, field: string): void {
  const compact = value.replace(SKU_COMPACT_RE, "").toUpperCase();
  if (SKU_LIKE_VIN_RE.test(compact)) {
    throw sensitiveIdentifierError(field, "vin", "invalid_sku");
  }
  if (SKU_LIKE_UPS_RE.test(compact) || SKU_LIKE_TRACKING_RE.test(compact)) {
    throw sensitiveIdentifierError(field, "tracking", "invalid_sku");
  }
  rejectEmbeddedIdentifiers(value, field, "invalid_sku");
}

/**
 * Free-text part fields (partDescription, partOther) hold ordinary prose, so
 * the whole-value VIN/UPS shape checks are NOT applied — a description like
 * "bolt pattern 5x114 3" also compacts to 17 alphanumerics. Only an unambiguous
 * whole-value shape is rejected here (pure digits = tracking); everything else
 * is covered by the cautious embedded scan.
 */
function rejectSensitivePartText(value: string, field: string): void {
  const compact = value.replace(SKU_COMPACT_RE, "").toUpperCase();
  if (SKU_LIKE_TRACKING_RE.test(compact)) {
    throw sensitiveIdentifierError(field, "tracking", "sensitive_identifier");
  }
  rejectEmbeddedIdentifiers(value, field, "sensitive_identifier");
}

function dateOrNull(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (!isValidIsoDate(value)) {
    throw new HttpError(400, "invalid_date", `${field} must be a YYYY-MM-DD date or null.`);
  }
  return value;
}

/**
 * Validate one part object (full shape). Also used by the targeted
 * parts-date PATCH, which revalidates the merged part so every stored row
 * satisfies the same invariants as a whole-claim write.
 */
export function validatePart(raw: unknown, index: number): PartInput {
  if (typeof raw !== "object" || raw === null) {
    throw new HttpError(400, "invalid_part", `parts[${index}] must be an object.`);
  }
  const p = raw as Record<string, unknown>;
  // Stable part id: a well-formed id is kept (the client sends back what it
  // received); anything else — junk, or nothing — is dropped and the worker
  // assigns a fresh one on write (service.ts withPartIds).
  const rawId = p.id;
  const id = typeof rawId === "string" && /^[0-9a-f]{8}$/.test(rawId) ? rawId : null;
  const partId = requireString(p.partId, `parts[${index}].partId`, 40);
  if (!PART_IDS.has(partId)) {
    throw new HttpError(400, "invalid_part", `parts[${index}].partId "${partId}" is not a known part.`);
  }
  const partOther = optionalBounded(p.partOther, `parts[${index}].partOther`, 120);
  if (partId === "other" && partOther === null) {
    throw new HttpError(
      400,
      "missing_field",
      `parts[${index}].partOther is required when partId is "other".`,
    );
  }
  if (partId !== "other" && partOther !== null) {
    throw new HttpError(
      400,
      "conflicting_field",
      `parts[${index}].partOther must be null unless partId is "other".`,
    );
  }
  if (partOther !== null) {
    rejectSensitivePartText(partOther, `parts[${index}].partOther`);
  }
  // Private fields (owner/admin only). Optional on input: pre-existing claims
  // stored before these fields existed carry parts JSON without these keys,
  // so absent normalizes to null rather than failing validation.
  const partDescription = optionalBounded(
    p.partDescription,
    `parts[${index}].partDescription`,
    200,
  );
  if (partDescription !== null) {
    rejectSensitivePartText(partDescription, `parts[${index}].partDescription`);
  }
  const partSku = optionalBounded(p.partSku, `parts[${index}].partSku`, 40);
  if (partSku !== null) rejectSensitiveSku(partSku, `parts[${index}].partSku`);
  const orderedDate = dateOrNull(p.orderedDate, `parts[${index}].orderedDate`);
  const arrivedDate = dateOrNull(p.arrivedDate, `parts[${index}].arrivedDate`);
  // Tesla's estimate. Deliberately NOT run through notFuture or chronology:
  // an estimate is expected to lie ahead, and one already in the past is a
  // legitimate state (the part is overdue), never an error.
  const expectedArrivalDate = dateOrNull(
    p.expectedArrivalDate,
    `parts[${index}].expectedArrivalDate`,
  );
  if (orderedDate !== null) notFuture(orderedDate, `parts[${index}].orderedDate`);
  if (arrivedDate !== null) {
    notFuture(arrivedDate, `parts[${index}].arrivedDate`);
    if (orderedDate !== null && daysBetween(orderedDate, arrivedDate) < 0) {
      throw new HttpError(
        400,
        "invalid_chronology",
        `parts[${index}] arrival date must not be before its order date.`,
      );
    }
  }
  return {
    id,
    partId,
    partOther,
    partDescription,
    partSku,
    orderedDate,
    arrivedDate,
    expectedArrivalDate,
  };
}

/**
 * Validate a complete claim input. PATCH flows must merge the stored claim
 * with the patch FIRST and pass the merged object here, so every stored row
 * always satisfies the same invariants.
 */
export function validateClaimInput(raw: unknown): ClaimInput {
  if (typeof raw !== "object" || raw === null) {
    throw new HttpError(400, "invalid_body", "A claim object is required.");
  }
  const b = raw as Record<string, unknown>;

  const model = requireString(b.model, "model", 20);
  if (!MODEL_IDS.has(model)) {
    throw new HttpError(400, "invalid_model", `model "${model}" is not a known Tesla model.`);
  }

  // Province is OPTIONAL (0005): it feeds no current public insight, so
  // requiring it blocked entry for zero dashboard value. NULL = unknown /
  // not provided — never fabricated; a provided value must be a known id.
  const province = cleanString(b.province);
  if (province !== null) {
    if (province.length > 40) {
      throw new HttpError(400, "field_too_long", "province is too long.");
    }
    if (!PROVINCE_IDS.has(province)) {
      throw new HttpError(400, "invalid_province", `province "${province}" is not known.`);
    }
  }

  // Shop is optional too (same rationale). When provided it keeps the strict
  // XOR + source-checked-id invariants.
  const shopId = cleanString(b.shopId);
  const shopOther = optionalBounded(b.shopOther, "shopOther", 120);
  if (shopId !== null && shopOther !== null) {
    throw new HttpError(400, "conflicting_field", "Provide either shopId or shopOther, not both.");
  }
  if (shopId !== null && !AUTHORIZED_SHOP_IDS.has(shopId)) {
    throw new HttpError(
      400,
      "invalid_shop",
      `shopId "${shopId}" is not a source-checked authorized shop.`,
    );
  }

  const reasonId = requireString(b.reasonId, "reasonId", 40);
  if (!CATEGORY_IDS.has(reasonId)) {
    throw new HttpError(400, "invalid_reason", `reasonId "${reasonId}" is not a known category.`);
  }
  // The detail text for "other" is OPTIONAL: the public insight only groups
  // by the canonical category, and mandatory free text was pure input effort
  // (plus one more place for identifiers to land). Still rejected on the
  // other categories, where it would be meaningless.
  const reasonOther = optionalBounded(b.reasonOther, "reasonOther", 120);
  if (reasonId !== "other" && reasonOther !== null) {
    throw new HttpError(
      400,
      "conflicting_field",
      'reasonOther must be null unless reasonId is "other".',
    );
  }

  const incidentDate = dateOrNull(b.incidentDate, "incidentDate");
  if (incidentDate !== null) notFuture(incidentDate, "incidentDate");

  const submittedDate = dateOrNull(b.submittedDate, "submittedDate");
  if (submittedDate === null) {
    throw new HttpError(400, "missing_field", "submittedDate is required.");
  }
  notFuture(submittedDate, "submittedDate");

  const completedDate = dateOrNull(b.completedDate, "completedDate");
  if (completedDate !== null) {
    notFuture(completedDate, "completedDate");
    if (daysBetween(submittedDate, completedDate) < 0) {
      throw new HttpError(
        400,
        "invalid_chronology",
        "completedDate must not be before submittedDate.",
      );
    }
  }

  // loanerCar is tri-state: null = unanswered/unknown (legacy clients may
  // omit it entirely), true/false = explicit answer. Anything else (strings,
  // numbers like 0/1, "yes") is rejected rather than coerced — a silent
  // "truthy" coercion would turn junk input into a stored answer.
  const loanerCarRaw = b.loanerCar;
  let loanerCar: boolean | null = null;
  if (loanerCarRaw !== undefined && loanerCarRaw !== null) {
    if (typeof loanerCarRaw !== "boolean") {
      throw new HttpError(
        400,
        "invalid_loaner_car",
        "loanerCar must be true, false, or null.",
      );
    }
    loanerCar = loanerCarRaw;
  }

  // carUsable follows the same unknown-is-null discipline with a strict
  // enum: null = unanswered/unknown (never read as "drivable"), otherwise
  // exactly one of the three drivability states. Junk is rejected, never
  // coerced (migration 0006; the column has no CHECK constraint — this
  // validation is the invariant).
  const CAR_USABLE_VALUES = ["drivable", "not_drivable", "parked_at_service"] as const;
  const carUsableRaw = b.carUsable;
  let carUsable: ClaimInput["carUsable"] = null;
  if (carUsableRaw !== undefined && carUsableRaw !== null) {
    if (
      typeof carUsableRaw !== "string" ||
      !CAR_USABLE_VALUES.includes(carUsableRaw as (typeof CAR_USABLE_VALUES)[number])
    ) {
      throw new HttpError(
        400,
        "invalid_car_usable",
        "carUsable must be \"drivable\", \"not_drivable\", \"parked_at_service\", or null.",
      );
    }
    carUsable = carUsableRaw as ClaimInput["carUsable"];
  }

  if (!Array.isArray(b.parts) || b.parts.length < 1) {
    throw new HttpError(400, "missing_field", "parts must be a non-empty array.");
  }
  if (b.parts.length > 20) {
    throw new HttpError(400, "too_many_parts", "At most 20 parts per claim.");
  }
  const parts = b.parts.map((p, i) => validatePart(p, i));

  const notes = optionalBounded(b.notes, "notes", 2000);

  return {
    model: model as ClaimInput["model"],
    province,
    shopId,
    shopOther,
    reasonId,
    reasonOther,
    incidentDate,
    submittedDate,
    completedDate,
    loanerCar,
    carUsable,
    parts,
    notes,
  };
}
