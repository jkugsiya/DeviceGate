# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Subscription capacity for every Claude account TeamClaude holds, read from its
  `GET /teamclaude/quota` endpoint: plan, status, and 5-hour, weekly and Fable weekly use per
  account on the admin overview.
- Pool totals weighted by plan size on the admin overview and the status page.
- Per-account capacity on the status page: plan, status, and 5-hour, weekly and Fable weekly
  remaining for each account, so a PC hitting 429s can see whether the whole pool is out.
  Accounts are numbered ("Account 1", "Account 2"…), never named.
- Pause and Resume buttons for each account on the admin overview, through TeamClaude's
  `POST /teamclaude/disable`. Each change is recorded in the audit log.
- Delete button for each account on the admin overview, through the `remove_account` tool of
  TeamClaude's management endpoint. You type the account's name to confirm. TeamClaude only
  allows it with `"mcp": "full"` in the `proxy` section of `teamclaude.json`; the error says so.
- Banked usage-limit resets on the admin overview: resets left and soonest expiry per account,
  from TeamClaude's `GET /teamclaude/resets` (TeamClaude 1.1.31+), and a **Use** button that
  spends one through `POST /teamclaude/resets/redeem`. The dialog shows what the reset clears
  and anything that would waste it. Each spend is recorded in the audit log.
- Default limits on a new **Limits** admin page. A device uses the default for every limit it
  leaves empty, and its own value replaces the default, higher or lower.
- README section on running several of your own Claude accounts through TeamClaude, and on
  `teamclaude probe` for keeping idle accounts' figures fresh.

### Changed

- The overview's device table sorts by this week's spend, highest first, instead of by name.
- Capacity figures no longer depend on recent traffic through DeviceGate. The response-header
  reading is kept only as a fallback when TeamClaude's quota endpoint is unavailable.

### Fixed

- A newly launched model no longer shows as $0 and slips past spend limits. Until its own rate is
  added, it is priced at the newest rate in its family and marked "≈" in the admin; the first
  restart after the rate is added corrects those requests.
- Claude Opus 5.6, Sonnet 5.6, Fable 5.2 and Mythos 5.2 are priced. Requests already recorded get
  their cost on the next start, so devices that used them may find themselves over a spend limit.
- Claude Sonnet 5.5 cache reads are priced at $0.10 per million tokens instead of $0.20. Run
  `bun run recompute-costs` to correct past requests.
- The 5-hour pool total no longer shows headroom while every account refuses requests. An
  account at its weekly limit used to count the 5-hour room it couldn't use; it now counts as
  used up until it can serve again, and the headline says "Used up" at 0%.
- Claude Haiku 5.5 is priced: $0.10 / $0.50 per million input / output tokens, or $0.50 / $2.50
  once the prompt passes 100K tokens. Its requests used to record no cost. The gateway prices
  them on its next start.
- The admin's enable/disable toasts for devices and models named the opposite of what had just
  happened.
- Sorting a table in the admin no longer scrolls the page back to the top, and no longer adds a
  Back-button step for every click.
- Paging the request log no longer jumps to the top of the page; each page opens at the top of
  the table. Resetting filters keeps your scroll position.
- Opening a model from the usage page keeps your date range and filters, and so does going back.
  "Show all time" on an empty model page stays on that model.
- Typing a year into a date filter reloads the results once, not once per digit.
- A rejected save on a device's access, limits or details, or on the default limits, keeps your
  edits instead of clearing the form.
- Disabled Previous and Next buttons can no longer be followed with the keyboard.
- Changing the chart's range or metric on the status page updates it in place. It used to reload
  the whole page and jump to the top.

## [0.1.0] - 2026-09-28

First public release.

### Added

- Streaming proxy for Claude Code in front of TeamClaude, with per-device tokens and the
  subscription beta headers restored.
- One-time setup codes and setup scripts for macOS, Linux and Windows.
- Per-device model allow-lists, daily and weekly request, token and spend (USD) quotas,
  requests-per-minute and concurrency limits.
- Usage explorer with per-device, per-model and per-day breakdowns, and API-equivalent cost tracking.
- Subscription 5-hour and weekly capacity read from upstream response headers.
- Admin UI with an audit log of every change and sign-in attempt.
- Public status page with remaining capacity, all-time and today totals, a usage-over-time chart
  (1D / 7D / 30D / 90D / All) and device rankings.
- Configurable `TIMEZONE` for quota windows, with DST handled.
- `Dockerfile` and `docker-compose.yml` for running the gateway in a container.
