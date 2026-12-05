import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtAgo, fmtIn } from "@/lib/format";
import type { AccountState, PoolQuota, QuotaWindow } from "@/lib/pool-quota";
import { type AccountResets, liveResets, type PoolResets, type ResetKind, resetsLeft } from "@/lib/pool-resets";
import { cn } from "@/lib/utils";
import { AccountDelete, AccountPauseToggle, AccountResetButton } from "./forms";

function QuotaBar({ label, window }: { label: string; window: QuotaWindow | null }) {
  const pct = window === null ? null : Math.round(window.used * 100);
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium">{label}</span>
        <span className="font-mono tabular-nums">{pct === null ? "—" : `${pct}%`}</span>
      </div>
      <Progress value={pct ?? 0} />
      <p className="text-xs text-muted-foreground">Resets {fmtIn(window?.resetAt)}</p>
    </div>
  );
}

/** A compact used-% cell for the account table. */
function WindowCell({ window }: { window: QuotaWindow | null }) {
  if (!window) return <span className="text-muted-foreground">—</span>;
  const pct = Math.round(window.used * 100);
  return (
    <div className="min-w-28 space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono tabular-nums">{pct}%</span>
        <span className="text-xs text-muted-foreground">{fmtIn(window.resetAt)}</span>
      </div>
      <Progress value={pct} />
    </div>
  );
}

const STATE_LABEL: Record<AccountState, string> = {
  available: "Available",
  throttled: "Rate limited",
  exhausted: "Limit reached",
  disabled: "Paused",
  error: "Error",
};

function StateBadge({ state }: { state: AccountState }) {
  if (state === "available") {
    return (
      <Badge variant="secondary">
        <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
        {STATE_LABEL[state]}
      </Badge>
    );
  }
  return <Badge variant={state === "exhausted" || state === "error" ? "destructive" : "outline"}>{STATE_LABEL[state]}</Badge>;
}

const KIND_LABEL: Record<ResetKind, string> = { weekly: "full", fable: "Fable", session: "5-hour", codex: "Codex" };

/**
 * An account's banked resets: how many are left, when the soonest expires, and a button per grant
 * that can be spent now. A grant with resets left that can't be spent says why instead.
 */
function ResetsCell({ name, resets }: { name: string; resets: AccountResets | undefined }) {
  if (!resets) return <span className="text-muted-foreground">—</span>;
  const { grants: live, left, expiresAt, expiresSoon, held } = liveResets(resets);
  if (left === 0) {
    return (
      <span className="text-muted-foreground" title={resets.error ?? undefined}>
        {resets.error && resets.grants.length === 0 ? "Unknown" : "None left"}
      </span>
    );
  }
  const blocked = live.find((g) => g.blocked)?.blocked;
  const kinds = new Set(live.map((g) => g.kind));
  return (
    <div className="flex min-w-36 items-center justify-between gap-3">
      <div>
        <div className="tabular-nums">
          {left} {kinds.size === 1 ? `${KIND_LABEL[live[0].kind]} ` : ""}left
        </div>
        {expiresAt !== null && (
          <p className={cn("text-xs text-muted-foreground", expiresSoon && "text-amber-700 dark:text-amber-400")}>
            Expires {fmtIn(expiresAt)}
          </p>
        )}
        {blocked && <p className="text-xs text-muted-foreground first-letter:uppercase">{blocked}</p>}
      </div>
      <div className="flex gap-2">
        {live
          .filter((g) => !g.blocked)
          .map((g) => (
            <AccountResetButton
              key={g.id}
              account={name}
              grant={g}
              held={held}
              label={kinds.size === 1 ? "Use" : `Use ${KIND_LABEL[g.kind]}`}
            />
          ))}
      </div>
    </div>
  );
}

function describe(pool: PoolQuota): string {
  if (pool.source === "teamclaude") {
    const enabled = pool.accounts.filter((a) => a.state !== "disabled");
    const ready = enabled.filter((a) => a.state === "available" || a.state === "throttled").length;
    const paused = pool.accounts.length - enabled.length;
    return [
      `${enabled.length} ${enabled.length === 1 ? "account" : "accounts"} in rotation`,
      `${ready} with capacity left`,
      paused > 0 && `${paused} paused`,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (pool.source === "headers") return `From the last response · updated ${fmtAgo(pool.updatedAt)}`;
  return "No requests seen yet";
}

/**
 * The overview's subscription card: pool totals, then one row per TeamClaude account. When the
 * quota endpoint is unavailable it falls back to the last response headers and says why.
 */
export function SubscriptionPool({ pool, resets }: { pool: PoolQuota; resets: PoolResets }) {
  const many = pool.accounts.length > 1;
  const showFable = pool.accounts.some((a) => a.fable);
  const showResets = pool.accounts.some((a) => resets.accounts[a.name]);
  const banked = pool.accounts.reduce((sum, a) => sum + resetsLeft(resets.accounts[a.name]), 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{many ? "Claude accounts" : "Claude subscription"}</CardTitle>
        <CardDescription>
          {describe(pool)}
          {showResets && ` · ${banked} ${banked === 1 ? "reset" : "resets"} banked`}
          {pool.error && <span className="block text-destructive">{pool.error}</span>}
          {/* Not repeated when the pool card already says TeamClaude is unreachable or misconfigured. */}
          {!pool.error && pool.source === "teamclaude" && resets.error && <span className="block">{resets.error}</span>}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-6 sm:grid-cols-2">
          <QuotaBar label={many ? "5-hour window, all accounts" : "5-hour window"} window={pool.fiveHour} />
          <QuotaBar label={many ? "Weekly, all accounts" : "Weekly"} window={pool.weekly} />
        </div>
        {pool.accounts.length > 0 && (
          <div className="overflow-hidden rounded-lg ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>5-hour</TableHead>
                  <TableHead>Weekly</TableHead>
                  {showFable && <TableHead>Fable weekly</TableHead>}
                  {showResets && <TableHead>Resets</TableHead>}
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pool.accounts.map((a, i) => (
                  // Names are unique within TeamClaude, but the index keeps React safe if not.
                  <TableRow key={`${a.name}-${i}`}>
                    <TableCell>
                      <div className="max-w-56 truncate font-medium">{a.name}</div>
                      {a.plan && <p className="text-xs text-muted-foreground">{a.plan}</p>}
                    </TableCell>
                    <TableCell>
                      <StateBadge state={a.state} />
                    </TableCell>
                    <TableCell>
                      <WindowCell window={a.fiveHour} />
                    </TableCell>
                    <TableCell>
                      <WindowCell window={a.weekly} />
                    </TableCell>
                    {showFable && (
                      <TableCell>
                        <WindowCell window={a.fable} />
                      </TableCell>
                    )}
                    {showResets && (
                      <TableCell>
                        <ResetsCell name={a.name} resets={resets.accounts[a.name]} />
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="flex justify-end gap-2">
                        <AccountPauseToggle name={a.name} paused={a.state === "disabled"} />
                        <AccountDelete name={a.name} />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
