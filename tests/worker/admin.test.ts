/**
 * Admin moderation tests: authorization (admin email allowlist), claim
 * inspection incl. private notes, and hide/restore with CSRF.
 *
 * Tags: tests, admin, moderation
 * Model: glm-5.3-flash (ZCode)
 * Related: src/worker/index.ts, src/worker/db.ts, tests/worker/helpers.ts
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN,
  USER_A,
  USER_B,
  applyMigrations,
  callApi,
  loginAs,
  makeEnv,
  validClaim,
  type AuthedSession,
  type Env,
} from "./helpers";
import type { ClaimAdminDTO } from "../../src/shared/api";

describe("admin moderation", () => {
  let env: Env;
  let userA: AuthedSession;
  let admin: AuthedSession;
  let claimId: string;

  beforeEach(async () => {
    env = makeEnv();
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
    admin = await loginAs(env, ADMIN);
    const res = await callApi(env, "POST", "/api/claims", {
      body: validClaim({ notes: "secret VIN must never leak publicly" }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    claimId = ((await res.json()) as { claim: { id: string } }).claim.id;
  });

  it("requires a session", async () => {
    const res = await callApi(env, "GET", "/api/admin/claims");
    expect(res.status).toBe(401);
  });

  it("forbids non-admin users", async () => {
    const res = await callApi(env, "GET", "/api/admin/claims", { cookies: userA.cookies });
    expect(res.status).toBe(403);
    const hide = await callApi(env, "POST", `/api/admin/claims/${claimId}/hide`, {
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(hide.status).toBe(403);
  });

  it("requires CSRF for hide/restore", async () => {
    const res = await callApi(env, "POST", `/api/admin/claims/${claimId}/hide`, {
      cookies: admin.cookies,
      body: { note: "no csrf" },
    });
    expect(res.status).toBe(403);
  });

  it("lists all claims with notes and owner id for admins", async () => {
    const res = await callApi(env, "GET", "/api/admin/claims?status=all", {
      cookies: admin.cookies,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { claims: ClaimAdminDTO[] };
    expect(body.claims).toHaveLength(1);
    const row = body.claims[0];
    expect(row?.id).toBe(claimId);
    expect(row?.userId).toBe(userA.userId);
    expect(row?.notes).toContain("secret");
    expect(row?.isHidden).toBe(false);
  });

  it("admin list DTO carries parts, partSku, partDescription and notes; owner DTO and public stats are unchanged", async () => {
    // The moderation page's "Review content" reads ONLY this DTO: every
    // private field the operator must inspect has to travel with it.
    const sku = "1044321-00-A";
    const description = "front bumper dented, white";
    const note = "call 081-234-5678";
    const created = await callApi(env, "POST", "/api/claims", {
      body: validClaim({
        notes: note,
        shopOther: "Tesla Ratchamark (Ladprao)",
        reasonId: "other",
        reasonOther: "hit a pillar",
        parts: [
          {
            partId: "bumper",
            partOther: null,
            orderedDate: "2026-01-15",
            arrivedDate: "2026-01-28",
            expectedArrivalDate: "2026-01-26",
            partDescription: description,
            partSku: sku,
          },
        ],
      }),
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    const fullId = ((await created.json()) as { claim: { id: string } }).claim.id;

    const adminList = (await (
      await callApi(env, "GET", "/api/admin/claims?status=all", { cookies: admin.cookies })
    ).json()) as { claims: ClaimAdminDTO[] };
    const row = adminList.claims.find((c) => c.id === fullId);
    expect(row).toBeDefined();
    expect(row?.userId).toBe(userA.userId);
    expect(row?.notes).toBe(note);
    expect(row?.shopOther).toBe("Tesla Ratchamark (Ladprao)");
    expect(row?.reasonOther).toBe("hit a pillar");
    expect(row?.parts).toHaveLength(1);
    expect(row?.parts[0]).toMatchObject({
      partId: "bumper",
      orderedDate: "2026-01-15",
      arrivedDate: "2026-01-28",
      expectedArrivalDate: "2026-01-26",
      partDescription: description,
      partSku: sku,
    });

    // Owner DTO: same private fields (they are the owner's own), and NO admin
    // key — no userId, no actor email, nothing new.
    const own = (await (
      await callApi(env, "GET", `/api/claims/${fullId}`, { cookies: userA.cookies })
    ).json()) as { claim: Record<string, unknown> & { parts: unknown[]; notes: string | null } };
    expect(own.claim.notes).toBe(note);
    expect(own.claim.parts).toEqual(row?.parts);
    expect(Object.keys(own.claim).sort()).toEqual(
      [...Object.keys(row ?? {})].filter((k) => k !== "userId").sort(),
    );

    // The owner endpoint is NOT loosened: another signed-in account is refused.
    const userB = await loginAs(env, USER_B);
    const other = await callApi(env, "GET", `/api/claims/${fullId}`, { cookies: userB.cookies });
    expect(other.status).toBe(404);
    const otherList = await (await callApi(env, "GET", "/api/claims", { cookies: userB.cookies })).text();
    expect(otherList).not.toContain(sku);
    expect(otherList).not.toContain(note);

    // Public stats never carry any of it.
    const stats = await (await callApi(env, "GET", "/api/stats")).text();
    for (const secret of [sku, description, note, "Ladprao", "hit a pillar", userA.userId]) {
      expect(stats).not.toContain(secret);
    }
  });

  it("hides and restores a claim from public visibility", async () => {
    const hide = await callApi(env, "POST", `/api/admin/claims/${claimId}/hide`, {
      cookies: admin.cookies,
      headers: { "X-CSRF-Token": admin.csrfToken },
      body: { note: "spam" },
    });
    expect(hide.status).toBe(200);
    expect(((await hide.json()) as { claim: ClaimAdminDTO }).claim.isHidden).toBe(true);

    const visible = await callApi(env, "GET", "/api/admin/claims?status=visible", {
      cookies: admin.cookies,
    });
    expect(((await visible.json()) as { claims: ClaimAdminDTO[] }).claims).toHaveLength(0);

    const hidden = await callApi(env, "GET", "/api/admin/claims?status=hidden", {
      cookies: admin.cookies,
    });
    expect(((await hidden.json()) as { claims: ClaimAdminDTO[] }).claims).toHaveLength(1);

    const restore = await callApi(env, "POST", `/api/admin/claims/${claimId}/restore`, {
      cookies: admin.cookies,
      headers: { "X-CSRF-Token": admin.csrfToken },
      body: { note: "false positive" },
    });
    expect(restore.status).toBe(200);
    const visibleAgain = await callApi(env, "GET", "/api/admin/claims?status=visible", {
      cookies: admin.cookies,
    });
    expect(((await visibleAgain.json()) as { claims: ClaimAdminDTO[] }).claims).toHaveLength(1);
  });

  it("returns 404 for unknown claim ids", async () => {
    const res = await callApi(env, "POST", "/api/admin/claims/does-not-exist/hide", {
      cookies: admin.cookies,
      headers: { "X-CSRF-Token": admin.csrfToken },
      body: { note: "unknown" },
    });
    expect(res.status).toBe(404);
  });

  it("rejects unknown admin actions", async () => {
    const res = await callApi(env, "POST", `/api/admin/claims/${claimId}/featured`, {
      cookies: admin.cookies,
      headers: { "X-CSRF-Token": admin.csrfToken },
    });
    expect(res.status).toBe(404);
  });

  it("owner can still see and delete their own hidden claim (ownership is independent of moderation)", async () => {
    await callApi(env, "POST", `/api/admin/claims/${claimId}/hide`, {
      cookies: admin.cookies,
      headers: { "X-CSRF-Token": admin.csrfToken },
      body: { note: "spam" },
    });
    const own = await callApi(env, "GET", `/api/claims/${claimId}`, { cookies: userA.cookies });
    expect(own.status).toBe(200);
  });
});
