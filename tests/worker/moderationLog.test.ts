/**
 * Moderation log (issue #7 / T6, migrations/0008): every hide/restore needs a
 * note and appends an immutable row with actor + note; the log is admin-only
 * and never public; hide/restore move a claim out of / back into the public
 * aggregate; deleting a claim removes its log rows; the owner DTO carries
 * isHidden.
 *
 * Tags: tests, admin, moderation, append-only, privacy
 * Model: glm-5.4 (ZCode)
 * Related: src/worker/app.ts, src/worker/db.ts (setClaimHidden,
 *   listModerationLog, deleteClaimRow, deleteUserAccount),
 *   migrations/0008_moderation_log.sql, tests/worker/admin.test.ts,
 *   tests/worker/stats.test.ts, tests/client/moderationCopy.test.tsx
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN,
  USER_A,
  USER_B,
  applyMigrations,
  callApi,
  createGuest,
  loginAs,
  makeEnv,
  validClaim,
  type AuthedSession,
  type Env,
} from "./helpers";
import type { ClaimDTO, ModerationLogEntryDTO, StatsResponse } from "../../src/shared/api";

async function createClaim(
  env: Env,
  session: AuthedSession,
  overrides: Partial<ClaimDTO> = {},
): Promise<string> {
  const res = await callApi(env, "POST", "/api/claims", {
    body: validClaim(overrides),
    cookies: session.cookies,
    headers: { "X-CSRF-Token": session.csrfToken },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { claim: ClaimDTO }).claim.id;
}

describe("moderation log", () => {
  let env: Env;
  let userA: AuthedSession;
  let admin: AuthedSession;
  let claimId: string;

  const act = (id: string, action: "hide" | "restore", note: unknown, who: AuthedSession = admin) =>
    callApi(env, "POST", `/api/admin/claims/${id}/${action}`, {
      cookies: who.cookies,
      headers: { "X-CSRF-Token": who.csrfToken },
      body: note === undefined ? undefined : { note },
    });
  const readLog = async (id: string, who: AuthedSession = admin) => {
    const res = await callApi(env, "GET", `/api/admin/claims/${id}/log`, { cookies: who.cookies });
    return { status: res.status, body: (await res.json()) as { log: ModerationLogEntryDTO[]; error?: unknown } };
  };
  const countLog = async (sql: string, ...params: string[]): Promise<number> => {
    const row = await env.DB.prepare(sql).bind(...params).first<{ n: number }>();
    return Number(row?.n ?? 0);
  };

  beforeEach(async () => {
    env = makeEnv({ STATS_ENABLED: "true" });
    await applyMigrations(env.DB);
    userA = await loginAs(env, USER_A);
    admin = await loginAs(env, ADMIN);
    claimId = await createClaim(env, userA);
  });

  it("writes one log row per action with actor + note", async () => {
    expect((await act(claimId, "hide", "  spam, duplicate of #ab  ")).status).toBe(200);
    expect((await act(claimId, "restore", "looked again: real case")).status).toBe(200);

    const { status, body } = await readLog(claimId);
    expect(status).toBe(200);
    expect(body.log).toHaveLength(2);
    expect(body.log[0]).toMatchObject({
      action: "hide",
      // Trimmed, actor = the moderator.
      note: "spam, duplicate of #ab",
      actorEmail: ADMIN.email,
    });
    expect(body.log[1]).toMatchObject({ action: "unhide", note: "looked again: real case", actorEmail: ADMIN.email });
    expect(typeof body.log[0]?.id).toBe("number");
    expect(typeof body.log[0]?.createdAt).toBe("string");

    const stored = await env.DB.prepare(
      `SELECT actor_id, actor_email, note, action FROM moderation_log WHERE claim_id = ?1`,
    ).bind(claimId).all<{ actor_id: string; actor_email: string; note: string; action: string }>();
    expect(stored.results).toHaveLength(2);
    expect(stored.results[0]).toEqual({ actor_id: admin.userId, actor_email: ADMIN.email, note: "spam, duplicate of #ab", action: "hide" });
  });

  it("refuses a missing or invalid note and logs nothing", async () => {
    for (const bad of [{}, "", "   ", 42, null, "x".repeat(201)]) {
      const res = await act(claimId, "hide", bad);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_note");
    }
    // No JSON body at all is refused too (invalid_json), still a 400.
    expect((await act(claimId, "hide", undefined)).status).toBe(400);
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(0);
    // And the claim was never hidden.
    const own = await callApi(env, "GET", `/api/claims/${claimId}`, { cookies: userA.cookies });
    expect(((await own.json()) as { claim: ClaimDTO }).claim.isHidden).toBe(false);
    // The boundary is inclusive: 200 chars pass.
    expect((await act(claimId, "hide", "y".repeat(200))).status).toBe(200);
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(1);
  });

  it("an action that asks for the state the claim is already in is a no-op and logs nothing", async () => {
    await act(claimId, "hide", "first");
    const again = await act(claimId, "hide", "second");
    expect(again.status).toBe(200);
    expect(((await readLog(claimId)).body.log).length).toBe(1);
  });

  it("non-admins cannot read the log (403) and a visitor gets 401", async () => {
    await act(claimId, "hide", "spam");
    expect((await readLog(claimId, userA)).status).toBe(403);
    const guest = await createGuest(env);
    expect((await readLog(claimId, guest)).status).toBe(403);
    const visitor = await callApi(env, "GET", `/api/admin/claims/${claimId}/log`);
    expect(visitor.status).toBe(401);
  });

  it("the log is not part of the owner DTO, the public stats or the public claim payloads", async () => {
    await act(claimId, "hide", "secret reason vip-note");
    const own = await callApi(env, "GET", `/api/claims/${claimId}`, { cookies: userA.cookies });
    const text = JSON.stringify(await own.json());
    expect(text).not.toContain("vip-note");
    expect(text).not.toContain(ADMIN.email);
    const stats = await (await callApi(env, "GET", "/api/stats")).text();
    expect(stats).not.toContain("vip-note");
    expect(stats).not.toContain(ADMIN.email);
    expect(stats).not.toContain("moderation");
  });

  it("the log for an unknown claim is 404", async () => {
    expect((await readLog("does-not-exist")).status).toBe(404);
    expect((await act("does-not-exist", "hide", "x")).status).toBe(404);
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(0);
  });

  it("an unknown action on a KNOWN claim is 404 (with a valid CSRF token) and changes nothing", async () => {
    // The real unknown-action request: the claim exists, the token is valid,
    // only the action verb is unknown. (An earlier version sent `hide` to an
    // unknown claim, which only exercised the 404 on the claim id.)
    const res = await callApi(env, "POST", `/api/admin/claims/${claimId}/featured`, {
      cookies: admin.cookies,
      headers: { "X-CSRF-Token": admin.csrfToken },
      body: { note: "promote" },
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(0);
    // Still visible, still unlogged.
    expect((await readLog(claimId)).body.log).toHaveLength(0);
    const own = await callApi(env, "GET", `/api/claims/${claimId}`, { cookies: userA.cookies });
    expect(((await own.json()) as { claim: ClaimDTO }).claim.isHidden).toBe(false);
  });

  it("hiding one of 5 claims suppresses the metric; restoring brings it back", async () => {
    // 5 visible claims clear the >= 5 gate.
    for (let i = 0; i < 4; i++) await createClaim(env, userA);
    const stats = async () => (await (await callApi(env, "GET", "/api/stats")).json()) as StatsResponse;
    expect((await stats()).summary.claimsTotal).toBe(5);

    await act(claimId, "hide", "wrong data");
    // 4 visible claims is under the >= 5 privacy gate: the count is
    // SUPPRESSED (null), which is exactly "excluded from the aggregate".
    const hidden = await stats();
    expect(hidden.status).toBe("insufficient_data");
    expect(hidden.summary.claimsTotal).toBeNull();

    await act(claimId, "restore", "owner corrected it");
    const restored = await stats();
    expect(restored.status).toBe("ok");
    expect(restored.summary.claimsTotal).toBe(5);
  });

  it("the owner DTO carries isHidden and keeps access while hidden", async () => {
    const before = await callApi(env, "GET", "/api/claims", { cookies: userA.cookies });
    expect(((await before.json()) as { claims: ClaimDTO[] }).claims[0]?.isHidden).toBe(false);

    await act(claimId, "hide", "spam");
    const listed = (await (await callApi(env, "GET", "/api/claims", { cookies: userA.cookies })).json()) as { claims: ClaimDTO[] };
    expect(listed.claims.find((c) => c.id === claimId)?.isHidden).toBe(true);
    const single = await callApi(env, "GET", `/api/claims/${claimId}`, { cookies: userA.cookies });
    expect(((await single.json()) as { claim: ClaimDTO }).claim.isHidden).toBe(true);
  });

  it("deleting the claim removes its log rows (owner delete)", async () => {
    await act(claimId, "hide", "spam");
    await act(claimId, "restore", "back");
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log WHERE claim_id = ?1`, claimId)).toBe(2);
    const del = await callApi(env, "DELETE", `/api/claims/${claimId}`, {
      cookies: userA.cookies,
      headers: { "X-CSRF-Token": userA.csrfToken },
    });
    expect(del.status).toBe(204);
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(0);
    expect((await readLog(claimId)).status).toBe(404);
  });

  it("account erasure removes the log rows of the claims AND of the moderator's own actions", async () => {
    // A claim by B, hidden by A (A is not an admin in this env, so drive the
    // row through the admin and erase the ADMIN's acting rows instead).
    const userB = await loginAs(env, USER_B);
    const bClaim = await createClaim(env, userB);
    const aClaim = await createClaim(env, userA);
    await act(bClaim, "hide", "admin acted");
    await act(claimId, "hide", "admin acted");
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(2);

    // Erasing B removes the rows of B's claim; the other row stays.
    await callApi(env, "DELETE", "/api/auth/account", { cookies: userB.cookies, headers: { "X-CSRF-Token": userB.csrfToken } });
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(1);

    // Erasing the moderator removes the rows carrying its email.
    await callApi(env, "DELETE", "/api/auth/account", { cookies: admin.cookies, headers: { "X-CSRF-Token": admin.csrfToken } });
    expect(await countLog(`SELECT COUNT(*) AS n FROM moderation_log`)).toBe(0);
    // The untouched claim survives, still hidden.
    expect(await countLog(`SELECT COUNT(*) AS n FROM claims WHERE id = ?1`, aClaim)).toBe(1);
  });
});
