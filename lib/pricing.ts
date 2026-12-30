/**
 * API-equivalent pricing for Claude models.
 *
 * Traffic through this gateway runs on a Claude subscription, so its marginal cost is zero. These
 * figures are what the same tokens would have cost at Anthropic's public API rates — a way to
 * compare devices and spot runaway usage, not a bill.
 *
 * Rates are US$ per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing.
 * Only input and output are listed because Anthropic derives the cache rates from input: a
 * 5-minute cache write costs 1.25x input, a 1-hour write 2x, and a cache read 0.1x (the exceptions
 * are Opus and Sonnet 5.5/5.6 at 0.05x and Fable/Mythos 5.1/5.2 at 0.025x). ccusage and tokscale pull
 * the same numbers from LiteLLM's price feed at runtime; a table of this size is not worth a network
 * dependency. Until a new model's entry is added here, its family's newest rate stands in.
 */

type Tier = { input: number; output: number };

type PriceEntry = {
  base: Tier;
  /** Rates for a prompt over `longAbove` tokens. Absent when the model prices its whole window flat. */
  long?: Tier;
  /** Prompt size at which `long` starts to apply. Defaults to 200K; Haiku 5.5 splits at 100K. */
  longAbove?: number;
  /** Cache-read cost as a multiple of input. */
  cacheRead?: number;
};

// Keyed by model id; a dated id like `claude-opus-4-1-20250805` matches its undated key. A newer
// point release never matches an older one's key (`claude-opus-5-5` is not `claude-opus-5`): it is
// priced as an estimate, and the admin flags it, until its own entry is added here.
// Listed newest first within each family; familyEntry() relies on that order.
const PRICES: Record<string, PriceEntry> = {
  "claude-opus-5-6": { base: { input: 4, output: 20 }, cacheRead: 0.05 },
  "claude-opus-5-5": { base: { input: 4, output: 20 }, cacheRead: 0.05 },
  "claude-opus-5": { base: { input: 5, output: 25 } },
  "claude-opus-4-8": { base: { input: 5, output: 25 } },
  "claude-opus-4-7": { base: { input: 5, output: 25 } },
  "claude-opus-4-6": { base: { input: 5, output: 25 } },
  "claude-opus-4-5": { base: { input: 5, output: 25 } },
  "claude-opus-4-1": { base: { input: 15, output: 75 } },
  "claude-opus-4": { base: { input: 15, output: 75 } },
  "claude-sonnet-5-6": { base: { input: 2, output: 10 }, cacheRead: 0.05 },
  "claude-sonnet-5-5": { base: { input: 2, output: 10 }, cacheRead: 0.05 },
  "claude-sonnet-5": { base: { input: 2, output: 10 } },
  "claude-sonnet-4-6": { base: { input: 3, output: 15 } },
  "claude-sonnet-4-5": { base: { input: 3, output: 15 }, long: { input: 6, output: 22.5 } },
  "claude-sonnet-4": { base: { input: 3, output: 15 }, long: { input: 6, output: 22.5 } },
  "claude-haiku-5-5": { base: { input: 0.1, output: 0.5 }, long: { input: 0.5, output: 2.5 }, longAbove: 100_000 },
  "claude-haiku-4-5": { base: { input: 1, output: 5 } },
  "claude-haiku-3-5": { base: { input: 0.8, output: 4 } },
  "claude-fable-5-2": { base: { input: 8, output: 40 }, cacheRead: 0.025 },
  "claude-fable-5-1": { base: { input: 10, output: 50 }, cacheRead: 0.025 },
  "claude-fable-5": { base: { input: 10, output: 50 } },
  "claude-mythos-5-2": { base: { input: 8, output: 40 }, cacheRead: 0.025 },
  "claude-mythos-5-1": { base: { input: 10, output: 50 }, cacheRead: 0.025 },
  "claude-mythos-5": { base: { input: 10, output: 50 } },
};

const CACHE_WRITE_5M = 1.25;
const CACHE_WRITE_1H = 2;
const CACHE_READ = 0.1;
const LONG_CONTEXT_DEFAULT = 200_000;
const PER_MILLION = 1_000_000;

/** What one million tokens of each kind costs, in US$. */
export type Rates = {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
};

/** Token counts for one request. `cacheCreation` is the total; `cacheCreation1h` is its 1-hour part. */
export type PricedUsage = {
  input: number;
  output: number;
  cacheCreation: number;
  cacheCreation1h: number;
  cacheRead: number;
};

// What may follow a key: nothing, or a suffix that isn't a minor version (`-5`, `-12-…`), which
// would make it a different model. Dates (`-20250805`) and other suffixes are fine.
const MINOR_VERSION = /^-\d{1,2}(?:-|$)/;

/** The model's own entry, or null when its version isn't listed. */
function exactEntry(model: string): PriceEntry | null {
  for (const [key, entry] of Object.entries(PRICES)) {
    if (model.startsWith(key) && !MINOR_VERSION.test(model.slice(key.length))) return entry;
  }
  return null;
}

/** The newest listed entry whose key starts with `prefix` (`claude-opus-`). */
function familyEntry(prefix: string): PriceEntry | null {
  const key = Object.keys(PRICES).find((k) => k.startsWith(prefix));
  return key ? PRICES[key] : null;
}

const FAMILY_PREFIX = /^claude-[a-z]+-/;

/**
 * True when the model has no rate of its own and is priced from the newest listed version of its
 * family. That keeps a model launched after this table was last edited counting toward spend and
 * limits from its first request; the figure is corrected once its entry is added.
 */
export function isEstimated(model: string | null | undefined): boolean {
  return !!model && !exactEntry(model) && ratesFor(model) !== null;
}

function ratesFrom(tier: Tier, cacheRead: number): Rates {
  return {
    input: tier.input,
    output: tier.output,
    cacheWrite5m: tier.input * CACHE_WRITE_5M,
    cacheWrite1h: tier.input * CACHE_WRITE_1H,
    cacheRead: tier.input * cacheRead,
  };
}

/**
 * Rates that apply to a request, or null when neither the model nor its family is listed here. An
 * unlisted version gets its family's newest rate (see isEstimated). `promptTokens` picks
 * the long-context tier: Anthropic bills the whole request at the higher rate once the prompt
 * (input + cache reads + cache writes) passes the model's threshold (200K, or 100K on Haiku 5.5).
 */
export function ratesFor(model: string | null | undefined, promptTokens = 0): Rates | null {
  if (!model) return null;
  const family = FAMILY_PREFIX.exec(model)?.[0];
  const entry = exactEntry(model) ?? (family ? familyEntry(family) : null);
  if (!entry) return null;
  const tier = entry.long && promptTokens > (entry.longAbove ?? LONG_CONTEXT_DEFAULT) ? entry.long : entry.base;
  return ratesFrom(tier, entry.cacheRead ?? CACHE_READ);
}

/** Per-token-kind cost in US$, so the UI can show where a device's spend actually goes. */
export type CostBreakdown = {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  total: number;
};

/** Cost of one request in US$, or null when the model has no published price here. */
export function costOf(model: string | null | undefined, u: PricedUsage): number | null {
  return breakdownOf(model, u)?.total ?? null;
}

export function breakdownOf(model: string | null | undefined, u: PricedUsage): CostBreakdown | null {
  const rates = ratesFor(model, u.input + u.cacheRead + u.cacheCreation);
  if (!rates) return null;
  // `input_tokens` from the API is already the uncached remainder, so the buckets never overlap.
  const write1h = Math.min(u.cacheCreation1h, u.cacheCreation);
  const write5m = u.cacheCreation - write1h;
  const cost = {
    input: (u.input * rates.input) / PER_MILLION,
    output: (u.output * rates.output) / PER_MILLION,
    cacheWrite: (write5m * rates.cacheWrite5m + write1h * rates.cacheWrite1h) / PER_MILLION,
    cacheRead: (u.cacheRead * rates.cacheRead) / PER_MILLION,
  };
  return { ...cost, total: cost.input + cost.output + cost.cacheWrite + cost.cacheRead };
}

/**
 * Rates for the newest priced version of a model family, given the registry's match prefix
 * (`claude-opus-`). Entries above are listed newest first, so the first match is the current one.
 */
export function familyRates(matchPrefix: string): Rates | null {
  const entry = familyEntry(matchPrefix);
  return entry ? ratesFrom(entry.base, entry.cacheRead ?? CACHE_READ) : null;
}
