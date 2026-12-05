import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseResets, poolResets, redeemReset, resetsLeft, UncertainRedeemError } from "../lib/pool-resets";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-05T12:00:00Z");

/** One grant as `GET /teamclaude/resets` lists it, shaped after a live TeamClaude 1.1.33 reading. */
const grant = (over: Record<string, unknown> = {}) => ({
  id: "grant_1",
  kind: "weekly",
  label: "One full limit reset (November 2026)",
  resetsLeft: 1,
  resetsTotal: 1,
  clears: ["five_hour", "seven_day", "seven_day_overage_included"],
  endsAt: T0 + 6 * DAY,
  next: true,
  blocked: null,
  warnings: [],
  ...over,
});

const details = (grants: unknown[], over: Record<string, unknown> = {}) => ({
  provider: "claude",
  error: null,
  ineligibleReason: null,
  atLimit: true,
  exhausted: ["seven_day"],
  cooldownUntil: null,
  weeklyResetsAt: T0 + 2 * DAY,
  fleetHoldUntil: null,
  grants,
  seenAt: T0,
  stale: false,
  retryAt: null,
  ...over,
});

describe("parseResets", () => {
  it("keys readings by account and skips accounts TeamClaude hasn't read yet", () => {
    const { accounts } = parseResets({
      ok: true,
      accounts: [
        { account: "a", provider: "claude", details: details([grant()], { fleetHoldUntil: T0 + 3_600_000 }), readableAt: null },
        { account: "b", provider: "claude", details: null, readableAt: null },
      ],
    });
    expect(Object.keys(accounts)).toEqual(["a"]);
    expect(accounts.a.holdUntil).toEqual(new Date(T0 + 3_600_000));
    expect(accounts.a.grants[0]).toMatchObject({ id: "grant_1", kind: "weekly", resetsLeft: 1, expiresAt: new Date(T0 + 6 * DAY) });
  });

  it("counts only resets that are left on unexpired grants", () => {
    const { accounts } = parseResets({
      accounts: [
        {
          account: "a",
          details: details([
            grant({ id: "spent", resetsLeft: 0, blocked: "no resets left" }),
            grant({ id: "live", resetsLeft: 2 }),
            grant({ id: "lapsed", endsAt: T0 - DAY }),
          ]),
        },
      ],
    });
    expect(resetsLeft(accounts.a, T0)).toBe(2);
    expect(resetsLeft(undefined, T0)).toBe(0);
  });
});

describe("poolResets", () => {
  beforeEach(() => vi.stubEnv("UPSTREAM_API_KEY", "tc-key"));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete (globalThis as { __poolResets?: unknown }).__poolResets;
  });

  it("says to update a TeamClaude without the resets routes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "unknown teamclaude control route" }, { status: 404 })));
    expect(await poolResets()).toEqual({ accounts: {}, error: expect.stringMatching(/1\.1\.31/) });
  });
});

describe("redeemReset", () => {
  const globals = globalThis as unknown as { __poolResets?: unknown; __poolQuota?: unknown };

  beforeEach(() => vi.stubEnv("UPSTREAM_API_KEY", "tc-key"));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("asks TeamClaude to spend the grant and drops both cached readings", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ ok: true, account: "a", redeemed: true, result: "reset", resetsLeft: 0, cleared: ["seven_day"] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    globals.__poolResets = globals.__poolQuota = { at: Date.now(), value: Promise.resolve(null) };

    expect(await redeemReset("a", "grant_1", false)).toEqual({ result: "reset", resetsLeft: 0, cleared: ["seven_day"] });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:3456/teamclaude/resets/redeem",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ account: "a", grantId: "grant_1" }) }),
    );
    expect(globals.__poolResets).toBeUndefined();
    expect(globals.__poolQuota).toBeUndefined();
  });

  it("sends force only when asked to pass the hold", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, result: "reset" }));
    vi.stubGlobal("fetch", fetchMock);
    await redeemReset("a", "grant_1", true);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: JSON.stringify({ account: "a", grantId: "grant_1", force: true }) }),
    );
  });

  it("passes TeamClaude's refusal through when nothing was spent", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, error: "no resets left" }, { status: 409 })));
    await expect(redeemReset("a", "grant_1", false)).rejects.toThrow("TeamClaude: no resets left");
  });

  it("flags a spend TeamClaude couldn't confirm either way", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, uncertain: true, error: "no verdict" }, { status: 502 })));
    await expect(redeemReset("a", "grant_1", false)).rejects.toBeInstanceOf(UncertainRedeemError);
  });

  it("tells an old TeamClaude apart from an unknown account, both of which answer 404", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "unknown teamclaude control route" }, { status: 404 })));
    await expect(redeemReset("a", "grant_1", false)).rejects.toThrow(/1\.1\.31/);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, error: 'no such account "a"' }, { status: 404 })));
    await expect(redeemReset("a", "grant_1", false)).rejects.toThrow('TeamClaude: no such account "a"');
  });
});
