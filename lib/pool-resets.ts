import { z } from "zod";
import { config } from "./config";
import { forgetPoolQuota } from "./pool-quota";

/**
 * Banked usage-limit resets: Anthropic grants some accounts a few resets that clear a spent limit
 * early. TeamClaude (1.1.31+) reads them as part of its routine usage probe and spends one on
 * request; DeviceGate shows them per account and asks TeamClaude to spend one.
 */

export type ResetKind = "weekly" | "fable" | "session" | "codex";

export type ResetGrant = {
  /** TeamClaude's handle for spending this grant. Admin-only: never put it on a public page. */
  id: string;
  kind: ResetKind;
  /** Anthropic's own name for the grant, e.g. "One full limit reset (November 2026)". */
  label: string | null;
  resetsLeft: number;
  resetsTotal: number | null;
  /** The limits a spend clears, in Anthropic's names: five_hour, seven_day, seven_day_overage_included. */
  clears: string[];
  expiresAt: Date | null;
  /** Why it can't be spent right now (none left, paused, not eligible…); null when it can. */
  blocked: string | null;
  /** Reasons a spend may be wasted, such as the account not being at a limit. They don't prevent it. */
  warnings: string[];
};

export type AccountResets = {
  /** Why the last reading failed. Grants from an earlier reading may still be listed. */
  error: string | null;
  atLimit: boolean | null;
  /** Limits the account is at, in the same names as `clears`. */
  exhausted: string[];
  /** Set for an hour after any reset in the pool was spent, or may have been. */
  holdUntil: Date | null;
  grants: ResetGrant[];
  seenAt: Date | null;
};

export type PoolResets = {
  /** Keyed by TeamClaude account name. Accounts that can't hold resets (API keys) are absent. */
  accounts: Record<string, AccountResets>;
  /** Why TeamClaude's resets endpoint couldn't be used. Null when it was. */
  error: string | null;
};

const ms = z.number().nullish();
const date = (n: number | null | undefined) => (n == null ? null : new Date(n));

// The subset of `GET /teamclaude/resets` used here; unknown fields are ignored.
const resetsPayload = z.object({
  accounts: z.array(
    z.object({
      account: z.string(),
      details: z
        .object({
          error: z.string().nullish(),
          atLimit: z.boolean().nullish(),
          exhausted: z.array(z.string()).nullish(),
          fleetHoldUntil: ms,
          seenAt: ms,
          grants: z.array(
            z.object({
              id: z.string(),
              kind: z.enum(["weekly", "fable", "session", "codex"]).catch("weekly"),
              label: z.string().nullish(),
              resetsLeft: z.number(),
              resetsTotal: z.number().nullish(),
              clears: z.array(z.string()).nullish(),
              endsAt: ms,
              blocked: z.string().nullish(),
              warnings: z.array(z.string()).nullish(),
            }),
          ),
        })
        .nullish(),
    }),
  ),
});

/** Turns a `/teamclaude/resets` payload into per-account readings. Accounts with no reading yet are left out. */
export function parseResets(json: unknown): PoolResets {
  const accounts: Record<string, AccountResets> = {};
  for (const { account, details: d } of resetsPayload.parse(json).accounts) {
    if (!d) continue;
    accounts[account] = {
      error: d.error ?? null,
      atLimit: d.atLimit ?? null,
      exhausted: d.exhausted ?? [],
      holdUntil: date(d.fleetHoldUntil),
      seenAt: date(d.seenAt),
      grants: d.grants.map((g) => ({
        id: g.id,
        kind: g.kind,
        label: g.label ?? null,
        resetsLeft: g.resetsLeft,
        resetsTotal: g.resetsTotal ?? null,
        clears: g.clears ?? [],
        expiresAt: date(g.endsAt),
        blocked: g.blocked ?? null,
        warnings: g.warnings ?? [],
      })),
    };
  }
  return { accounts, error: null };
}

/**
 * What can still be spent on an account, read against one clock: grants with resets left that
 * haven't expired, their total, the soonest expiry, and whether the post-spend hold is running.
 */
export function liveResets(account: AccountResets, now = Date.now()) {
  const grants = account.grants.filter((g) => g.resetsLeft > 0 && (g.expiresAt === null || g.expiresAt.getTime() > now));
  const expiries = grants.flatMap((g) => (g.expiresAt ? [g.expiresAt.getTime()] : []));
  const expiresAt = expiries.length > 0 ? Math.min(...expiries) : null;
  return {
    grants,
    left: grants.reduce((sum, g) => sum + g.resetsLeft, 0),
    expiresAt,
    expiresSoon: expiresAt !== null && expiresAt - now < 2 * 86_400_000,
    held: account.holdUntil !== null && account.holdUntil.getTime() > now,
  };
}

/** Resets an account can still spend. */
export function resetsLeft(account: AccountResets | undefined, now = Date.now()): number {
  return account ? liveResets(account, now).left : 0;
}

const TOO_OLD = "Update TeamClaude to 1.1.31 or newer to see and use banked resets.";

async function readResets(): Promise<PoolResets> {
  let res: Response;
  try {
    const { UPSTREAM_URL, UPSTREAM_API_KEY } = config();
    // Reads what TeamClaude already holds; it sends nothing upstream, so polling it is free.
    res = await fetch(`${UPSTREAM_URL}/teamclaude/resets`, {
      headers: { "x-api-key": UPSTREAM_API_KEY },
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
  } catch {
    return { accounts: {}, error: "TeamClaude isn't reachable." };
  }
  // Older TeamClaude answers unknown control routes with 404.
  if (res.status === 404 || res.status === 501) return { accounts: {}, error: TOO_OLD };
  if (res.status === 401 || res.status === 403) return { accounts: {}, error: "TeamClaude rejected UPSTREAM_API_KEY." };
  if (!res.ok) return { accounts: {}, error: `TeamClaude answered ${res.status}.` };
  try {
    return parseResets(await res.json());
  } catch {
    return { accounts: {}, error: "TeamClaude's resets response wasn't in the expected shape." };
  }
}

const CACHE_MS = 30_000;
const cache = globalThis as unknown as { __poolResets?: { at: number; value: Promise<PoolResets> } };

/** Every account's banked resets, for the admin overview. Cached for 30 seconds. */
export function poolResets(now = Date.now()): Promise<PoolResets> {
  const hit = cache.__poolResets;
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  const value = readResets();
  cache.__poolResets = { at: now, value };
  return value;
}

export type RedeemOutcome = {
  /** Anthropic's verdict, e.g. "reset". */
  result: string | null;
  resetsLeft: number | null;
  cleared: string[];
};

/** A spend whose answer was lost: the reset may be gone. Kept apart so the admin is told to wait, not retry. */
export class UncertainRedeemError extends Error {}

const redeemReply = z.object({
  ok: z.boolean().nullish(),
  result: z.string().nullish(),
  resetsLeft: z.number().nullish(),
  cleared: z.array(z.string()).nullish(),
  error: z.string().nullish(),
});

/**
 * Spends one reset from an account's grant through `POST /teamclaude/resets/redeem`. There is no
 * undo. TeamClaude reads the account fresh before claiming and refuses a second spend anywhere in
 * the pool for an hour after one; `force` overrides only that hold, and is meant for when the
 * admin was shown it. Throws with a message fit for the admin when nothing was spent, and an
 * UncertainRedeemError when TeamClaude couldn't tell.
 */
export async function redeemReset(account: string, grantId: string, force: boolean): Promise<RedeemOutcome> {
  const { UPSTREAM_URL, UPSTREAM_API_KEY } = config();
  let res: Response;
  try {
    res = await fetch(`${UPSTREAM_URL}/teamclaude/resets/redeem`, {
      method: "POST",
      headers: { "x-api-key": UPSTREAM_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ account, grantId, ...(force && { force: true }) }),
      // TeamClaude refreshes the token, reads fresh, then claims, each bounded by its own timeouts.
      signal: AbortSignal.timeout(45_000),
      cache: "no-store",
    });
  } catch (err) {
    // A timeout means the request went out and the answer didn't come back.
    if (err instanceof Error && err.name === "TimeoutError") {
      forgetCaches();
      throw new UncertainRedeemError("TeamClaude didn't answer in time, so the reset may or may not have been spent.");
    }
    throw new Error("TeamClaude isn't reachable.");
  }
  if (res.status === 401) throw new Error("TeamClaude rejected UPSTREAM_API_KEY.");
  const reply = redeemReply.safeParse(await res.json().catch(() => null));
  const body = reply.success ? reply.data : null;
  // 404 is also TeamClaude's answer for an unknown account, which explains itself.
  if (res.status === 404 && (!body?.error || body.error.startsWith("unknown teamclaude control route"))) throw new Error(TOO_OLD);
  if (res.status === 502) {
    forgetCaches();
    throw new UncertainRedeemError(body?.error ? `TeamClaude: ${body.error}` : "TeamClaude couldn't tell whether the reset was spent.");
  }
  if (!res.ok || !body?.ok) {
    throw new Error(body?.error ? `TeamClaude: ${body.error}` : `TeamClaude answered ${res.status}.`);
  }
  forgetCaches();
  return { result: body.result ?? null, resetsLeft: body.resetsLeft ?? null, cleared: body.cleared ?? [] };
}

/** A spend changes both the grants and the account's quota, so both readings go stale. */
function forgetCaches() {
  delete cache.__poolResets;
  forgetPoolQuota();
}
