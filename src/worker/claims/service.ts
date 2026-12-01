/**
 * Claim use-cases: ownership-scoped CRUD and DTO mapping.
 *
 * Another user's claim yields 404 (not 403) so the API never confirms that a
 * claim id exists. Private fields (notes, partDescription, partSku) appear
 * only in owner/admin DTOs; public stats expose counts and medians only.
 *
 * Tags: claims, ownership, crud
 * Model: glm-5.3-flash (ZCode); part-date expectedUpdatedAt glm-5.4 (ZCode, #15)
 * Related: src/worker/claims/schema.ts, src/worker/db.ts, tests/worker/claims.test.ts
 */

import type { ClaimDTO } from "../../shared/api";
import { HttpError } from "../http";
import { randomHex } from "../base64";
import {
  deleteClaimRow,
  getClaim,
  insertClaim,
  listClaimsByUser,
  newClaimId,
  nextUpdatedAt,
  nowIso,
  updateClaimRow,
  updateClaimRowIfUnchanged,
  type ClaimRow,
} from "../db";
import { validateClaimInput, validatePart } from "./schema";

/**
 * Owner-visible DTO (includes private notes). Part rows stored before
 * partDescription/partSku existed lack those keys in parts_json; the mapping
 * below normalizes them to explicit nulls so every DTO has the same shape.
 */
function toPartDTO(part: ClaimRow["parts"][number]): ClaimDTO["parts"][number] {
  return {
    id: part.id ?? null,
    partId: part.partId,
    partOther: part.partOther ?? null,
    partDescription: part.partDescription ?? null,
    partSku: part.partSku ?? null,
    orderedDate: part.orderedDate ?? null,
    arrivedDate: part.arrivedDate ?? null,
    // Parts stored before the field existed lack the key: unknown, not "on time".
    expectedArrivalDate: part.expectedArrivalDate ?? null,
  };
}

/**
 * Give every part a stable, unique id. A part arriving with a well-formed
 * id keeps it (that is how an edit preserves identity); anything else — a
 * new part, a legacy row, a client-supplied duplicate — gets a fresh one.
 */
function withPartIds(parts: ClaimRow["parts"]): ClaimRow["parts"] {
  const used = new Set<string>();
  return parts.map((part) => {
    let id = part.id ?? null;
    if (id === null || used.has(id)) {
      do {
        id = randomHex(4);
      } while (used.has(id));
    }
    used.add(id);
    return { ...part, id };
  });
}

/** Owner-visible DTO (includes private notes). */
export function toClaimDTO(row: ClaimRow): ClaimDTO {
  return {
    id: row.id,
    model: row.model as ClaimDTO["model"],
    province: row.province,
    shopId: row.shopId,
    shopOther: row.shopOther,
    reasonId: row.reasonId,
    reasonOther: row.reasonOther,
    incidentDate: row.incidentDate,
    submittedDate: row.submittedDate,
    completedDate: row.completedDate,
    // Rows stored before loaner_car existed read as null (unanswered), never
    // as "no" — same explicit-null normalization as the private part fields.
    loanerCar: row.loanerCar ?? null,
    // Same for carUsable (0006): unknown stays unknown, never "drivable".
    carUsable: (row.carUsable ?? null) as ClaimDTO["carUsable"],
    parts: row.parts.map(toPartDTO),
    notes: row.notes,
    status: row.completedDate !== null ? "completed" : "ongoing",
    // Owner-facing hidden status (0008): the claim stays the owner's to edit
    // or delete; this only tells them it is out of the public statistics.
    isHidden: row.hidden,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createClaim(
  db: D1Database,
  userId: string,
  raw: unknown,
): Promise<ClaimDTO> {
  const input = validateClaimInput(raw);
  const now = nowIso();
  const row: ClaimRow = {
    id: newClaimId(),
    userId,
    model: input.model,
    province: input.province,
    shopId: input.shopId,
    shopOther: input.shopOther,
    reasonId: input.reasonId,
    reasonOther: input.reasonOther,
    incidentDate: input.incidentDate,
    submittedDate: input.submittedDate,
    completedDate: input.completedDate,
    // Optional on input (legacy clients omit it); absent normalizes to null.
    loanerCar: input.loanerCar ?? null,
    carUsable: input.carUsable ?? null,
    parts: withPartIds(input.parts),
    notes: input.notes,
    hidden: false,
    createdAt: now,
    updatedAt: now,
  };
  await insertClaim(db, row);
  return toClaimDTO(row);
}

async function getOwnClaimOr404(db: D1Database, id: string, userId: string): Promise<ClaimRow> {
  const row = await getClaim(db, id);
  if (row === null || row.userId !== userId) {
    throw new HttpError(404, "not_found", "Claim not found.");
  }
  return row;
}

export async function listOwnClaims(db: D1Database, userId: string): Promise<ClaimDTO[]> {
  const rows = await listClaimsByUser(db, userId);
  return rows.map(toClaimDTO);
}

export async function getOwnClaim(
  db: D1Database,
  id: string,
  userId: string,
): Promise<ClaimDTO> {
  return toClaimDTO(await getOwnClaimOr404(db, id, userId));
}

/**
 * Partial update: provided top-level fields replace stored ones; a present
 * `parts` array replaces the whole array. The merged record is re-validated
 * in full, so chronology and shape invariants always hold.
 */
export async function patchOwnClaim(
  db: D1Database,
  id: string,
  userId: string,
  raw: unknown,
): Promise<ClaimDTO> {
  if (typeof raw !== "object" || raw === null) {
    throw new HttpError(400, "invalid_body", "A patch object is required.");
  }
  const stored = await getOwnClaimOr404(db, id, userId);
  const patch = raw as Record<string, unknown>;
  // Optimistic concurrency (optional): an editor that loaded the claim at
  // `expectedUpdatedAt` must not overwrite a change made since — in another
  // tab, or by a quick action. The whole form re-sends every field, so a
  // silent last-write-wins would erase that change. Refused, never merged.
  const expectedUpdatedAt = patch.expectedUpdatedAt;
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== stored.updatedAt) {
    throw new HttpError(
      409,
      "stale_claim",
      "This claim was changed elsewhere. Reload it, then apply your edit again.",
    );
  }
  const pick = <T>(patched: unknown, value: T): T | unknown =>
    patched !== undefined ? patched : value;
  const merged = {
    model: pick(patch.model, stored.model),
    province: pick(patch.province, stored.province),
    shopId: pick(patch.shopId, stored.shopId),
    shopOther: pick(patch.shopOther, stored.shopOther),
    reasonId: pick(patch.reasonId, stored.reasonId),
    reasonOther: pick(patch.reasonOther, stored.reasonOther),
    incidentDate: pick(patch.incidentDate, stored.incidentDate),
    submittedDate: pick(patch.submittedDate, stored.submittedDate),
    completedDate: pick(patch.completedDate, stored.completedDate),
    loanerCar: pick(patch.loanerCar, stored.loanerCar),
    carUsable: pick(patch.carUsable, stored.carUsable),
    parts: pick(patch.parts, stored.parts),
    notes: pick(patch.notes, stored.notes),
  };
  const input = validateClaimInput(merged);
  const row: ClaimRow = {
    ...stored,
    ...input,
    parts: withPartIds(input.parts),
    updatedAt: nextUpdatedAt(stored.updatedAt),
  };
  // The pre-check above is only a fast path; THIS is the guarantee.
  const written = await updateClaimRowIfUnchanged(db, row, stored.updatedAt);
  if (!written) {
    throw new HttpError(
      409,
      "stale_claim",
      "This claim was changed elsewhere. Reload it, then apply your edit again.",
    );
  }
  return toClaimDTO(row);
}

export async function deleteOwnClaim(
  db: D1Database,
  id: string,
  userId: string,
): Promise<void> {
  await getOwnClaimOr404(db, id, userId);
  await deleteClaimRow(db, id);
}

/**
 * Targeted single-part date update ("อะไหล่มาแล้ว" quick action). Only the
 * three date keys are patchable — category/SKU/description go through the
 * full editor — and the merge happens SERVER-SIDE so the rest of the parts
 * array can never be lost to a stale client copy (the whole-array PATCH
 * would overwrite concurrent edits). The part is addressed by its stable id
 * when it has one, else by its index, resolved against the STORED array and an out-of-range/foreign claim is a
 * 404, exactly like the claim-level routes.
 */
export async function patchOwnPartDates(
  db: D1Database,
  id: string,
  userId: string,
  key: string,
  raw: unknown,
): Promise<ClaimDTO> {
  const stored = await getOwnClaimOr404(db, id, userId);
  // `key` is the part's stable id when the client has one, else its index
  // (older clients, and rows saved before ids existed). An id stays valid
  // even if another tab reordered the parts in the meantime.
  const index = /^\d{1,2}$/.test(key)
    ? Number(key)
    : stored.parts.findIndex((p) => p.id === key);
  if (index < 0 || index >= stored.parts.length) {
    throw new HttpError(404, "not_found", "Part not found.");
  }
  if (typeof raw !== "object" || raw === null) {
    throw new HttpError(400, "invalid_body", "A patch object is required.");
  }
  const patch = raw as Record<string, unknown>;
  for (const key of Object.keys(patch)) {
    if (
      key !== "orderedDate" &&
      key !== "arrivedDate" &&
      key !== "expectedArrivalDate" &&
      key !== "expectedUpdatedAt"
    ) {
      throw new HttpError(
        400,
        "invalid_field",
        "Only orderedDate, arrivedDate and expectedArrivalDate can be patched on a part.",
      );
    }
  }
  // Optional version precondition (#15): a caller that recorded this date
  // against `expectedUpdatedAt` — e.g. one whose sign-in ran out and whose
  // request was replayed after signing in again — must not land it on a
  // claim that changed in the meantime. Refused, never merged; the caller
  // decides. The compare-and-swap below stays the guarantee.
  if (patch.expectedUpdatedAt !== undefined && patch.expectedUpdatedAt !== stored.updatedAt) {
    throw new HttpError(
      409,
      "stale_claim",
      "This claim was changed elsewhere. Reload it, then record the date again.",
    );
  }
  const current = stored.parts[index]!;
  const mergedPart = validatePart(
    {
      id: current.id ?? null,
      partId: current.partId,
      partOther: current.partOther,
      partDescription: current.partDescription,
      partSku: current.partSku,
      orderedDate: patch.orderedDate !== undefined ? patch.orderedDate : current.orderedDate,
      arrivedDate: patch.arrivedDate !== undefined ? patch.arrivedDate : current.arrivedDate,
      expectedArrivalDate:
        patch.expectedArrivalDate !== undefined
          ? patch.expectedArrivalDate
          : current.expectedArrivalDate,
    },
    index,
  );
  const row: ClaimRow = {
    ...stored,
    parts: stored.parts.map((p, i) => (i === index ? mergedPart : p)),
    updatedAt: nextUpdatedAt(stored.updatedAt),
  };
  // Two devices recording arrivals on DIFFERENT parts at once would each
  // re-send the whole parts array and the later write would drop the first
  // arrival. The compare-and-swap makes the loser a visible 409 instead.
  const written = await updateClaimRowIfUnchanged(db, row, stored.updatedAt);
  if (!written) {
    throw new HttpError(
      409,
      "stale_claim",
      "This claim was changed elsewhere. Reload it, then record the date again.",
    );
  }
  return toClaimDTO(row);
}
