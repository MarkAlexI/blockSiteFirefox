# Firefox Desktop E2E - BlockDistraction **5.8.2**

## 5.8.2 Daily Limit / BFCache

The native upgrade group tests a no-update 5.8.0 control and real 5.8.0 / 5.8.1 updates to the current package while a tracked page is cached. A restore requires trusted persisted pageshow, unchanged document token/timeOrigin and draft, and no new origin GET. An update-induced fresh document is recorded separately, never as BFCache evidence. The accounting gate verifies native alarms, exact frozen/hidden milliseconds, Back/Forward and tab visibility transitions, natural exhaustion and independent blocked/allowed HTTP requests. ActivityLog records delivered events and durable writes, not raw DOM listener counts.

## 5.8.0 UI acceptance

Existing native blocking-page and Main menu scenarios now record actual layout and assert 44 CSS px navigation/Close targets. Main menu keeps the 320–2560 px frame, LTR/RTL and native zoom/toolbar probes. No new scenario or browser support claim; full native candidate acceptance is pending.

## Standalone listener lifecycle diagnostic (Mozilla Bug 2087790)

Run from the repository root after installing the existing E2E dependencies
(`npm --prefix e2e ci`). Supply local browser/driver binaries; the probe creates
an isolated headless session and installs a disposable MV3 fixture with its own
ID and only the `storage` permission. It never installs BlockDistraction or
uses the current browser profile.

```sh
node e2e/listener-lifecycle-probe.mjs \
  --binary=/path/to/firefox --driver=/path/to/geckodriver \
  --output=/path/to/listener-evidence.json --expect=observe \
  --batches=40000,40000,40000,40000,40000
```

Use `--expect=retained` only for a known affected positive-control build, and
`--expect=released` for a known fixed build; otherwise use `observe`. For an
older driver without `--allow-system-access` (verified with geckodriver 0.35.0),
set `BD_GECKODRIVER_LEGACY=1`. An unsupported privileged diagnostic fails; it
does not silently substitute a JS listener count. The output contains actual
storage write/readback and callback evidence, parent proxy-map counts, optional
parent resident-memory samples and one extension-tab close/reopen cycle.

This tests `storage.onChanged`, not DOM listeners. The actual callback contract
is strict in all modes, including on affected builds. The privileged proxy-map
shape may change with Firefox releases; `observe` does not certify that a build
is fixed. Memory samples are descriptive, not a leak verdict. The result is not
coverage of the real toolbar Popup, background restart, Android, or natural
BlockDistraction use. Keep this diagnostic outside the default CI inventory.

## Daily Limit observer lifecycle

The injected visibility observer stops its own listener after extension context
invalidation. Temporary message-delivery failures keep a live observer active. Node lifecycle tests cover teardown, reinjection
and late responses; native extension update/reload acceptance remains separate.

## Native backup-file recovery (150)

The real file input selects one path three times: oversized, malformed JSON,
then a corrected UTF-8 backup with a BOM and a Unicode profile name. An oversized
file must reject before File.text; the native malformed read completes before a
test-only gate holds its result. A trusted conflicting Clear All activation must
not prompt or mutate. Every rejected phase preserves rules, profiles, settings
and exact inactive Daily Limit milliseconds, announces the localized error and
releases the input and action lock. The corrected same-name selection needs one
real native confirmation, one production replaceAll, two refreshed Options,
cleared old usage, the Unicode profile and a native blocked navigation.

No file contents, native read results, confirmation or successful write are
fabricated. Firefox 128 accepts only its observed unmanaged confirm through
WebDriver; later Firefox's advertised automatic handler is not raced.
The evidence gate has independent negative controls; unit models are not native
browser acceptance. The current inventories are Chromium 130 core / 149 overall,
Firefox 105 core / 150 overall, including 45 required Firefox 128 bodies.
No retry, timeout, release file or historical/macOS smoke selection changes.
Android file pickers remain separate coverage.


## Recovery storage failure (149)

The owned browser profile injects a rejected reset write before calling the native storage API. This is fault injection, not a reproduced native quota failure. Real UI and trusted Enter/Escape must keep the original protection and rule intact, announce the localized save error, unlock controls after rejection, and allow cancellation. Another Options still requires the original password; only its later explicit authenticated deletion may remove the rule. Cancellation restores the same opener if it survives, or exactly Add rule if another Options refresh removed it. No hash or password-verification result is fabricated.

Current selection: Chromium 129 core bodies / 148 overall; Firefox 104 core / 149 overall, including 44 in the required Firefox 128 group. Existing retries, deadlines, historical ESR 115 and 24-case macOS smoke sets are unchanged. Android Back and actual storage quota exhaustion remain outside this scenario.


## Native password recovery (148)

The real UI creates the old password and performs license-key recovery. A test
probe holds the native reset call before commit, then holds only its real
successful acknowledgement. Escape and duplicate Enter cannot close/replay that
write. A second Options document still requires the old password before commit
and can cancel independently. The real success alert/reload then clears the old
document; a newly created password rejects the old password in the other Options
and authorizes exactly one explicit deletion. Native storage and WebCrypto
results are never fabricated. The probe is restricted to the owned test profile.

Firefox 128 reports the real recovery alert without an automatic BiDi handler;
the scenario accepts that observed alert through native WebDriver. A later
Firefox's advertised automatic handler remains responsible for its alert.
No page-level alert replacement or invented reload is used.

The shared evidence gate has negative controls; model tests do not establish
native behavior. Scenario 148 remains required in core and Firefox 128 (44 bodies).
This is desktop coverage; Android Back remains a separate manual check.

## Native close behavior (146, 147)

Scenario 146 drives the production Rule Packs/schedule dialogs, a test-only
native popover, trusted Escape and exact focus return. Where the browser exposes
CloseWatcher, it also creates two test-only custom closers before the first
user input in a new document: one Escape closes that group. Earlier interaction
can leave extra activation allowance, so a reused document is not this control. On
Firefox 128 the API diagnostic is explicitly unsupported; native dialog behavior
still has to pass. A real WebCrypto result is held after completion, cancelled,
then released after a new password prompt has a fresh draft. The old result must
not authorize deletion, erase that draft or close the new prompt. Removing the
opener separately requires focus to return to Add rule.

Scenario 147 uses a genuine action Popup and XTEST pointer, typing and Escape.
It requires one native view, trusted Delete clicks, unchanged rules/password
state, and an empty prompt on reopen. It reports modal-only and whole-surface
browser dismissal separately: a destroyed Popup cannot claim in-document focus
restoration. These are Linux headed desktop tests, not Android Back tests.

Run Firefox with `node runner.mjs --headed --filter=146` and `--filter=147`.
Chromium uses `close-behavior.spec.mjs` in the existing required core group.
Firefox 128 also requires both bodies. Existing deadlines/retries remain intact.
No CloseWatcher handler or popover is added to the shipped extension.

## Native C0 URL padding scenario 145

Five rule spellings and sixteen URL cases separate ignored C0 padding from
encoded controls inside paths, double encoding, DEL, foreign hosts and queries.
Require 170 native visits, 30 blocks before HTTP, 140 fresh HTTP/DOM identities,
five rejected canonical aliases and an unchanged inactive Daily Limit budget.
Padding-only input must be rejected without installing a filter. Trailing DEL
remains encoded; the existing substring rule for `left` still matches `left%7F`.
The native tabs.url projection and independent positive/negative controls remain
mandatory. This extends the existing real HTTP fixture, without document routes.

## Required core and URL CI lanes

Run 50028593050 completed all 127 former core bodies, then reached its
25-minute aggregate limit. The split matrix passed in run 50041869477.
The current matrix contains 102 core and 28 URL bodies in separate required jobs,
alongside lifecycle, overdue and upgrade. Run
`BD_E2E_GROUP=urls node runner.mjs --headed` for the URL lane.
The default all suite contains 147 bodies, Firefox 128 requires 42 and each macOS
architecture still requires 24. Individual assertions, retry policy, 25-minute
step and 40-minute job budgets remain unchanged. The aggregate requires every
matrix job, both macOS jobs and Firefox 128. Missing URL bodies fail acceptance.

## Native control-character URL scenario 144

Four rule spellings and eighteen URL cases distinguish literal TAB/LF/CR stripping
from encoded %09/%0A/%0D paths, including controls inside the HTTP scheme,
double encoding, hostname TAB, URL padding and query
controls. Require 152 native visits, 18 blocks before HTTP, 134 fresh HTTP/DOM
identities and four rejected canonical aliases. Expected serialization is explicit
corpus data; production matchers consume captured native tabs.url with only the
unique marker replaced. Inactive Daily Limit budgets and remainders stay exact.
The existing offline Firefox proxy and Chromium loopback DNS mapping are retained;
Playwright document route fulfillment is not used.

## Native backslash URL scenario 143

Four rule spellings and twelve URL cases distinguish raw path separators,
backslash-style HTTP input, repeated separators, encoded %5C, double-encoded
%255C, encoded slashes and backslashes inside queries. Require 104 native visits,
14 blocks before HTTP, 90 fresh HTTP/DOM identities and four rejected aliases.
Expected serialized URLs are declared independently; production matchers consume
captured native tabs.url with only the unique path marker replaced. Inactive
Daily Limit budgets and exact remainders survive additions, duplicates and removal.
Fixture transport remains offline HTTP proxy in Firefox and real loopback HTTP
behind Chromium DNS mapping, without Playwright document route fulfillment.

## Native URL authority scenario 142

Four rule spellings and twelve URL cases distinguish actual hostnames from
userinfo, encoded credentials, repeated @ signs, deceptive username text and
unrelated query text. Require 104 native visits, 30 blocks before HTTP, 74 fresh
HTTP/DOM documents, four rejected canonical duplicates and exact inactive budgets.
Native tabs.url and location.href may retain credentials or redact them exactly;
hostname, port, path and query must remain unchanged. HTTP receipts carry the
actual destination without userinfo. Production matchers use captured native URLs.
The fixture uses the existing offline Firefox proxy or Chromium loopback DNS
mapping; navigation requests are not fulfilled by Playwright routes.

## Native IPv6 loopback scenario 141

Five rule spellings and seven URL spellings cover expanded, zero-padded,
compressed and embedded-IPv4 forms of ::1. Every run performs 110 visits:
50 unarmed preflights, 50 armed visits, and 10 removal controls. Require
40 blocks before HTTP and 70 fresh HTTP/DOM identities. Every allowed numeric
document must traverse a real IPv6 socket. Two listeners share one owned port:
::1 serves IPv6, while 127.0.0.1 serves Chromium's existing DNS controls.
Firefox's two .test controls retain its offline proxy. Native tabs.url,
production matchers, duplicate rejection and exact inactive budgets are checked.

## Native numeric IPv4 scenario 140

Seven rule spellings and ten URL spellings cover compact, integer, hexadecimal,
octal, percent-encoded and dotted IPv4 hosts. Every run performs 196 visits:
91 unarmed preflights, 91 armed visits, and 14 rule-removal controls. Require
77 blocks before HTTP and 119 fresh HTTP/DOM identities. Numeric requests use
a real loopback server in both engines; only the two Firefox .test controls
use its existing offline proxy. Production matchers consume captured tabs.url.
Canonical aliases must reject duplicate rules, independent Basic controls and
deceptive-host/path controls must agree, and exact inactive budgets remain
123417/43991 ms. No shared launcher or fixture preferences change.

## Native URL boundary scenario 139

Scenario 139 carries its unique visit marker in the path, preserving absent
queries, explicit empty `?`/`#`, and fragments. Four phases cover final `^`,
`^|`, a caret separator between path parts, and literal `%5E` versus `%255E`.
Every run performs 100 unconditional native visits: 46 unarmed preflights,
46 armed visits, and 8 rule-removal controls. The production predicate and
compiled selector consume captured `tabs.url`; independent positive/negative
controls, zero-length end matches, fresh HTTP/DOM UUIDs and exact inactive
budgets are required. Chromium uses real loopback HTTP and Firefox uses its
real HTTP proxy; document requests are never fulfilled by a Playwright route.


## Native special URL encoding scenario 138

Four differential phases compare literal/encoded pipe and plus, separators and
double encoding. All navigation attempts execute independently of the model.
The production predicate and compiled selector receive the browser's captured
tabs.url representation; original typed input is diagnostic only. Each phase
also has an independent Basic positive control, unrelated-path negative control
and two real API deletion controls. Across four phases: 80 attempts; native
block/HTTP counts are observed per browser. Exact inactive budgets and the
unrelated rule persist. Uses the existing reserved HTTP fixture, without route
fulfillment. The caret before the port retains advanced DNR syntax explicitly.

## Native URL canonicalization scenario 137

Six phases exercise Unicode and punycode targets, literal and percent-encoded
dot segments, unreserved ~ versus %7E/%7e, double-encoding controls, domain
boundaries and partial-path suffixes. Real rules:add/rules:delete calls install and remove native filters.
Each run requires 39 unarmed preflights, 39 armed visits (21 blocked before
HTTP, 18 allowed) and six removal controls: 84 attempts and 63 fresh HTTP/DOM
identities. Compiler and JS matcher run in the installed production extension;
ASCII serialized expectations are declared independently. Exact inactive
budgets 123417/43991 ms, lastSample=null and the unrelated saved rule persist.
Chrome uses real loopback HTTP behind DNS mappings; Firefox uses its native
loopback HTTP proxy. Neither transport fulfills these document requests.

The Firefox 128 compatibility group requires all 39 bodies. Run `49115606756`
exhausted its former 10-minute aggregate budget after 30 successful bodies.
The group now has 20 minutes plus separate job room for setup and reports;
individual scenario deadlines, retries and the complete-result gate are unchanged.

## Cross-process frame request scenario 130

Scenario 130 reuses the six document/control cases and exact-budget oracle from
121 with three different loopback sites: 127.0.0.1, 127.0.0.2 and 127.0.0.3.
Firefox browser chrome independently reads each actual BrowsingContext and
WindowGlobalParent. Passing requires Fission running, different real content
process IDs, webIsolated remote types, exact document URLs/fragments and the
native parent tree matching the separately observed DOM nesting. Different
ports or preferences alone do not count as process isolation.

The passive webRequest journal must agree with scripting frame IDs, types and
parents. Embedded Basic and exhausted Daily Limit pages remain loaded; their
top-level controls are blocked before any origin hit. Existing parent documents,
native processes, statistics and 123417/43991/60000ms budgets remain intact.
Only a disposable runtime gains read-only webRequest permission, as in 121;
the fixture leaves production background code and release permissions untouched.

Run `node runner.mjs --filter=130`. The body belongs to core and the pinned
Firefox 128 compatibility group. The previous 121 fixture still uses one IP and
different ports. This Firefox desktop test does not establish Chromium OOPIF,
worker attribution, Android or frame process-swap behavior.

## Persistent empty DNR peer scenario 129

Scenario 129 installs a fixture-owned extension with the DNR permission and no
rules before the unchanged production package. Both installations remain
persistent across a real process restart with the same extension UUIDs and a
warm startup cache. The first controlled main-frame request runs before the
fresh extension probe. Native API reads, rule editing, an allowed positive
control and exact inactive usage budgets are checked independently.

It runs in core and retains the checked-out production version. Run it with
`node runner.mjs --filter=129` and a Developer Edition/Nightly or compatible ESR
binary that permits persistent unsigned QA add-ons, including the helper.
Firefox 145 Developer Edition reproduces
Mozilla bug 2006233 and is expected to fail the normal enforcement assertions;
148+ supplies a browser-fix control. Desktop evidence does not establish the
cause of an Android telemetry event. No production workaround is included.

## Response header conditions scenario 128

RuleCondition.responseHeaders is distinct from RuleAction.responseHeaders.
Chromium supports response matching; Firefox128/158 do not support responseHeaders
or excludedResponseHeaders as conditions. Scenario128 verifies this boundary
without changing release permissions or worker bytes.

Two generated static rules retain the unsupported fields in their source JSON.
Matching/nonmatching server-header variants are blocked before any HTTP hit;
per-rule disable/restore proves the keys were ignored. Four dynamic/session
batches reject an unsupported key atomically and retain an installed valid
sentinel. Removing only the sentinel allows the exact URL; restoring it blocks
again. Cleanup allows all six original URLs. Expected totals:30 attempts /
16 blocks,14 HTTP probes,12 documents. These are unsupported-feature assertions.

The Chromium branch separately exercises30 response-stage cases in two source
orders:POST arrival, late block/redirect/header modification, allowance cutoffs
and exact-URL causal controls. It expects126 attempts /30 blocked responses,
120 HTTP probe/landing requests and90 documents. Native Firefox results do not
establish that branch's acceptance.

Both variants retain123417/43991/60000ms,lastSample=null and old/current history.
The owned minute alarm is paused only for manual fixture API rules and restored
before production Basic/Daily main-frame blocks. Active elapsed-time accounting,
cold restart, mobile, CSP and other protocols remain separate scopes.

Fresh installation waits for both rule migration and the native install Options
tab before direct fixture seeding. The migration marker alone precedes
`onInstalled`'s credential initialization: a delayed initial read can otherwise
overwrite seeded Pro credentials and hide paid controls, as in scenario 63.
Both conditions share the existing 20-second startup budget. The observed URL
comes from the installed manifest, including pinned upgrade baselines.
Persistent restarts retain the migration check and pre-UI DNR observation;
they do not wait for an install page. Scenario actions, assertions and retries
are unchanged.

## allowAllRequests frame inheritance scenario 125

The disposable runtime adds only an owned static ruleset and retains all release
permissions and production worker bytes. Six cases cover static/dynamic/session
owner rules on main_frame and sub_frame, in both installation orders. Different
origins host the parent, child and grandchild; each document makes same-origin
native fetches so intentional blocks do not generate CORS diagnostics. Every
origin has explicit lower/equal/higher-priority block rules in another ruleset.

The owner and descendants retain the lower/equal exemption, while higher
priority requests, a sibling outside an allowed child, the parent and another
tab remain controlled. A native hash link keeps document tokens/timeOrigin and
encoded fragments. A plain allow document loses inherited permissions. Removing
the owner rule (or its disposable static ruleset) and navigating back to the
exact original URL is the causal negative control; the rule is then restored.
HTTP tokens and zero origin
hits distinguish an allowed response from a real pre-request block. An unblocked
resource in every document is a positive connectivity control.

The oracle checks all manual rule readbacks, original ruleset/alarm restoration,
all usage snapshots and observed writes at 123417/43991/60000ms, lastSample=null,
and complete production daily statistics for Basic/exhausted Daily Limit blocks.
This is warm single-extension API acceptance; active elapsed-time accounting,
headers, other extensions, cold startup, OOPIF and mobile remain separate scopes.
Scenario 125 is accepted by the current headed CI in both engines, including
Firefox 128 compatibility. Mac smoke remains 24; existing bodies/helpers remain.

## HTTP header precedence scenario 126

A disposable static ruleset and native dynamic/session rules exercise both
request and response headers against an owned no-store HTTP echo server.
Six allowance cases cover allow/allowAllRequests in each source with header
modifiers at priorities 10, 20 and 30 against allowance priority 20. Removing
the owner is a causal control; inherited allowance uses native reload to obtain
a fresh document at the exact same URL. Nine collision cases rotate the highest
set/append/remove rule through all three sources with distinct priorities.
Request append uses lowercase accept from Chromium's supported allowlist.

Each order yields 21 native fetches and 18 documents: 42 fetches and 36 documents
in total. The oracle correlates server request echoes and original sent response
headers with page-visible results, exact URLs/fragments, rule readbacks and
cleanup. Historical/current statistics are prepopulated; both production blocks
must preserve all earlier history and exact 123417/43991/60000ms budgets with
lastSample=null. Synthetic API delivery and added release permissions are absent.
This is a warm single-extension HTTP-header scope. Response-header conditions,
cache/SW, OOPIF, cold initialization and active accounting stay separate;
scenario 127 covers a separate warm multi-extension scope. Local Firefox 158/128 headless acceptance and headed hosted CI are
distinct; new Chromium native acceptance must come from its own CI.

## Independent extension precedence scenario 127

The Firefox 128 compatibility group contains 29 native bodies. Its CI step has
a ten-minute aggregate budget inside the existing fifteen-minute job budget.
This includes real scheduled waits, main-frame DNR checks and final teardown;
the individual scenario assertions and complete pinned-result gate are retained.

The production runtime is used without manifest or worker changes. Two generated
helper extensions have only DNR host access to loopback. Native install A/B,
uninstall/reinstall A, per-helper rule readbacks and three causal ruleset-disable
controls establish independent extension ownership. Reused numeric rule IDs
belong to different extensions; priorities 1 versus 100000 cannot override
cross-extension action precedence. Peer allow/allowAllRequests never cancels
another peer's block, and redirect/header conflict ownership is observed in both
sequential installation orders. Cleanup removes both helpers and all 15 URLs are
then fetched without peer interference before Basic/Daily production blocks.

Each run observes 30 case runs, 51 fetch attempts (12 blocked / 39 HTTP hits),
45 HTTP control documents and 3 native helper registrations. Exact budgets,
passive usage writes, original production rules and old/current statistics are
checked throughout. Owned-name/path/ID guards prevent the helper controller from
uninstalling the production extension. Temporary XPI installation is used in
Firefox. Chromium uses the pipe-backed persistent context and its required
--enable-unsafe-extension-debugging flag only for 127; no port fallback is used.
This warm invariant test does not assert native tab visibility or elapsed time.

Keep browser expectations separate: Chrome permits another extension's later
append after append. Pinned Firefox 128/158 ModifyHeadersBase requires identical
ruleManager for every later append; its native traces therefore retain only the
first modifying peer's append. Pinned sources also retain bug 1786059: extension
order is last RuleManager creation, not a proven restart-safe installation order.
Sequential install/reinstall is accepted here; cold/multi-extension restart and
Firefox DNR startup-cache issue 2006233 need separate tests.

## Current release and upgrade matrix

Scenario 90 checks production Whitelist validation, canonical duplicate rejection,
unrelated query text, native blocking and unchanged Focus path/port scope.
Inventory is **147 = 102 core + 28 urls + 14 lifecycle + 1 overdue + 2 upgrade**;
macOS smoke remains 24 per architecture.

Scenario 46 freezes its spent budget after native tab removal, DNR enforcement,
clearing the deadline and releasing the last foreground accounting owner. The
same 35-second deadline applies. Later snapshots and passive usage writes must
preserve whole seconds and millisecond remainders, with no rounding or tolerance.
This lets the final real foreground sample finish before exhausted iframe and
main-frame controls begin. Production accounting and permissions are unchanged;
macOS arm64 must verify the candidate in its own CI.

The upgrade group retains 5.4.14 and targets actual 5.6.9 → 5.7.10.
The recent source is release commit `91031a020ee4ef166fd86dcf07115670a8475b42`.
Both cases retain saved budgets, fresh Options readiness, the original Focus
session deadline and their Stop/completion-sound controls. Existing saved
Whitelist rows are not rewritten. See [preparation and acceptance](version-upgrade.md).

Scenario 91 checks the four-character minimum through the real worker and Options
editor, rejected-write atomicity, and continued use of saved short targets and budgets.

Scenario 92 checks website access to both public entry pages and denial of seven
private resources, extension-owned access to those dependencies, native host
permission setup, an exhausted Daily Limit, the blocked-page close button and
a custom redirect with encoded query parameters and a fragment.

Scenarios 93–100 cover Pomodoro work/break transitions, Hardcore, automatic
continuation, stale actions, native overdue recovery, Free controls and restart.
Scenario 95 requires a persistent add-on installation on Firefox.

Scenarios 101–102 cover Main menu navigation, the 1200px layout cap, native
200% tab zoom, narrow translated forms and genuine toolbar popup sizing.

Scenario 117 uses an owned temporary runtime to delay successful native
storage results across a real background restart. It measures message-first,
navigation-first and same-task first actions, exact replies and retained
fragments/budgets. Only the temporary worker gains a first-import probe;
production runtime files and manifest permissions remain unchanged.

Scenario 117 explicitly requires `check_pro_expiry` (1440 minutes) and
`update_scheduled_rules` (1 minute), finite native `scheduledTime` values and
unique alarm names before the cold wake, while native storage is held and in
the final snapshot. Both periodic deadlines must stay equal to their pre-wake
values; the timing fence must match the observed inventory. An empty `getAll()`
is a failure and the test never creates or repairs alarms. The four worker
regressions exercise actual initialization handlers with modeled APIs: pending
setup shared by cold import/startup/browser-update, repeated active Hardcore
Focus initialization, repair of one missing alarm and isolated alarm-read
failure. These checks do not claim full-process restart, first-install Popup,
complete conditional-alarm inventory or physical device sleep/wake coverage.

Scenario 134 starts a two-minute manual Hardcore Focus Session through the
packaged Popup reader UI, then restarts the full browser process twice in the
same persistent profile. Before opening any extension view after the first
restart, a browser-parent read checks the active original session, exact
completion deadline, complete alarm inventory, native DNR, revisions and exact
123417/43991 ms inactive budgets. Active restoration is mandatory: observing
the session only after its deadline cannot pass. The scenario observes one
genuine completion alarm at the original deadline, one statistics increment,
Focus-only access restored and Basic protection retained. A second restart
checks the completed state before UI and rules out another completion after
opening readers. It neither seeds/reconciles after restart nor sends Stop,
changes Date, reschedules alarms or extends a deadline. It runs in the Linux
lifecycle lane and minimum-128 compatibility lane; macOS smoke is unchanged.
This is full-process manual Focus coverage, separate from scheduled Focus25,
cold event-page43, native toolbar133 and physical sleep/wake.


Scenario 116 measures forty distinct custom redirects with real held HTTP
301/302 responses, a successful landing and a repeated-pair loop control.
Every native checkpoint and counter is checked; encoded fragments and
unrelated Daily Limit millisecond remainders must remain intact.

Scenario 118 delays selected actual native `tabs.onUpdated` completion callbacks
in an owned temporary runtime. It checks completion after an SPA fragment change,
a stale callback while a newer HTTP chain is loading, and JavaScript revisits
after completed web/blocked documents. Native arguments, production worker body
and manifest are preserved; exact counters, URL fragments and unrelated Daily
Limit millisecond budgets are required.

Scenario 119 repeats that strict protocol over native loopback HTTPS, including
real held TLS response headers, same-document fragments, stale completion and
post-block JavaScript revisits. The server records encryption and the negotiated
TLS version for every request. Firefox trusts a disposable fixture CA only in its
owned profile; Chromium permits only the ephemeral leaf's SPKI at launch. No global
certificate bypass, new production permission, deadline or retry is added.
The TLS fixture and its Node tests require OpenSSL; `BD_OPENSSL` selects the executable.

Scenario 120 ports the strict Chromium R10 warm-cache checks to native Firefox
WebDriver/BiDi. It retains scenario 108's existing plaintext HTTP coverage and
adds four real HTTPS controls: 301/302 with Basic blocking and exhausted Daily
Limits. A disposable fixture CA is trusted only in the owned profile; normal
certificate validation and the existing proxy's outbound isolation remain enabled.
Cold/warm native link clicks must reuse both responses without another server
request, retain the cached HTML token and encoded fragment, create a new document
without BFCache or a site worker, and report `response.fromCache` in passive BiDi.
Activating the saved profile must then block the source before the cached landing
script executes, with one block and unchanged Daily Limit seconds/remainders in
snapshots and a passive storage trace. Four distinct paths prevent query-only
rule aliasing. No runtime instrumentation, new permission, timeout or retry is added.
The same body runs in core and the pinned Firefox 128 compatibility job.
Node checks and local headless runs are separate from fresh headed CI acceptance.

Scenario 121 records native `webRequest` document types, frame IDs and parent
IDs for a main document, direct iframe and nested iframe. Three real HTTP
loopback origins use distinct ports and `no-store` responses. Native scripting
IDs and DOM nesting independently check the raw request journal, retaining full
frame ID numbers without 32-bit coercion. Top-level middle/leaf controls precede
active Basic and exhausted Daily Limit checks: embedded documents and the parent
must remain intact, while top-level targets are blocked exactly once. Encoded
fragments, parent timeOrigin and exact 123417/43991/60000ms budgets are checked.

Only the disposable test manifest gains read-only `webRequest`. Every other
runtime byte, including the worker, remains identical; the product manifest and
permissions are unchanged. Existing scenario 46 retains unmodified-package
acceptance. Scenario 121 runs in core and Firefox 128 compatibility, using the
same body and deadlines. This is HTTP/cross-origin-port coverage, not all
cross-site/OOPIF, HTTPS, worker subrequest or mobile variations. Local headless
native results do not replace the candidate's own headed CI.

Scenario 122 observes native request, webNavigation and tabs events while an
old document's real sendBeacon POST is held at an owned HTTP server. The same
tab navigates between 127.0.0.1 and 127.0.0.2, then changes history/hash without
reloading, then reaches a native Basic or exhausted Daily Limit blocked page.
Only after that page is complete does the server return the old POST's 204.
The raw late request remains owned by the old document and must leave the new
blocked document, counters and 123417/43991/60000ms budgets intact. API clocks
remain separate; no total cross-API event order is required. Native HTTP-document
IDs are required on Chrome106+/Firefox153+, while Firefox128 is independently
checked by native frame0, DOM tokens and performance.timeOrigin. Blocked-page
DOM is read directly, without scripting injection into extension pages. Firefox
correlates it with native commits; Chromium filters extension-scheme navigation
events, so no blocked-page native frame/document ID is fabricated.

Only the disposable test manifest adds read-only webRequest and webNavigation.
The release manifest, worker and all other runtime bytes stay unchanged;
scenario121 and ordinary-package46 remain unchanged. This covers the controlled
late network response, not every event interleaving, process swap, prerender,
OOPIF, Android or sleep/wake. The body is in core and Firefox128 compatibility;
macOS smoke remains24. Local headless results need their own headed CI.

Scenario 123 exercises static/dynamic/session DNR precedence with16 real HTTP
fetch cases in two enable/add orders. Each source wins with explicit priorities;
same-priority allow/block/redirect precedence is checked separately from the
same-action redirect tie. Firefox's documented session tie-break is checked;
Chromium may choose any matching redirect and no stable tie order is assumed.
Dynamic/session insertion arrays are reversed in the second phase.

Only the disposable manifest appends a static ruleset and its generated JSON.
All existing runtime files except that manifest are byte-identical, including
the worker; permissions are unchanged. The owned profile's minute reconcile
alarm is paused while manual fixture dynamic rules are installed, then restored
before ordinary production Basic/exhausted Daily Limit main-frame controls.
This isolates native XHR precedence from production synchronization; it is not a
cold-start or lifecycle test. The control document's encoded fragment/token/
timeOrigin and123417/43991/60000ms budgets stay exact. Fixture rules are removed,
original rulesets retained and the temporary package deleted. No feedback or
request-observer permission, fake clock or synthetic network response is used.
Old104/121/122 remain unchanged. Core includes123 in both engines and Firefox128
compatibility includes it; macOS smoke remains24. Basecaa352a has its own green CI.

Scenario124 adds main-frame block/redirect arbitration:10 cases in forward and
reverse static/dynamic/session install orders. No allow rule masks these cases.
Every address first succeeds as XHR from an unmatched control document, then a
native link attempts that same main-frame target. Passive BiDi fetchError is
correlated by real context and URL. Firefox returns NS_ERROR_ABORT and retains
the old document; that signal alone is insufficient. Every block additionally
requires a causal control: remove only its winning manual fixture source,
follow the same link from a fresh control document, require the remaining
redirect, then restore exact rules. Server tokens, new timeOrigin, source and
the encoded destination fragment prove the committed main-frame document.

Firefox's session→dynamic→static equal-action/priority tie is strict; Chromium
may select any matching source. Only the disposable static resource/descriptor
is added; no observer permission or worker instrumentation is used. The owned
minute reconcile alarm is paused only for manual fixtures and restored before
ordinary Basic/exhausted Daily Limit controls. All snapshots and passive usage
writes preserve123417/43991/60000ms. Earlier123 and its helpers are unchanged.
Run `node runner.mjs --headed --filter=124` from e2e after native setup.
The new body belongs to core and Firefox128 compatibility; macOS smoke stays24.
This is warm main-frame API acceptance, not cold startup, other extensions,
modifyHeaders, allowAllRequests, Android or suspend/resume. Its own CI is pending.

## macOS smoke CI

The workflow additionally runs 24 existing acceptance scenarios on Apple Silicon
and Intel macOS. Linux, both Mac jobs and the Firefox 128 ESR compatibility job must
pass the final `e2e` check.
See [browser setup, coverage and evidence limits](macos-smoke.md).
The initial native macOS jobs passed 24/24 on both architectures in run
41916846967. See the [Linux dependency setup follow-up](ci-follow-up-2026-11-05.md).

## Firefox ESR compatibility CI

The additional `compatibility` group executes 29 selected scenarios
on pinned Firefox 128.0 ESR / geckodriver 0.35.0. It checks actual browser identity,
persistent installation and every scenario body before accepting the report.
The `esr115` group retains seven historical controls for earlier packages only;
the current manifest requires Firefox 128 or newer. The overall inventory is
134; compatibility repeats those bodies on another browser.
See [setup, observed Firefox 113 failure and evidence limits](firefox-compatibility.md).

Both Linux setup paths preserve the GitHub image's cloud-local-first APT mirror
order and official fallbacks. The mirror transport restarts selection for each
file; forcing external archives first can exhaust setup while the cloud mirror
works. Every APT call uses command-line overrides: one retry, 15-second
connect/inactivity timeouts, no index translations and a required error on any
incomplete update. Effective values and the mirror list are logged. The Firefox
128 dependency step retains its five-minute budget; scenario deadlines are unchanged.

## 5.5.9 CI follow-up (2026-11-03)

The new upgrade rule-action control attempted editing during the intentionally
preserved active Focus session. Stop Focus through the real Popup first, then
wait for the native Options Focus lock to clear before clicking. Recovery
readiness and permission to edit during Focus are distinct conditions. Keep the
same update-preservation assertions, native clicks, deadlines and retry policy.

Firefox overdue acceptance now uses the already-tested Chromium observation:
alarm delivery and an inactive Focus session can precede completion of the queued
next-occurrence rearm. Require the future next alarm in the bounded observation,
with all preservation and no-replay assertions retained.

These are test-only corrections on 5.5.9. They do not fix or reproduce the reported
Android `rules_connection_timeout`; that report needs live worker registration
state from the affected browser. Native CI acceptance of this follow-up is pending.

## Options update investigation **5.5.9** (2026-11-03)

The real Kiwi update failure recurred on 5.5.8 and required a browser restart.
Detection worked; the native cause is not established. The independent recovery
panel can now copy a local, fixed-schema report without a worker or module
imports. One sanitized failure snapshot survives restart and is also included in
normal diagnostics. It contains stage states and fixed error codes, not saved
rules, hostnames, extension IDs, license values, raw messages or stacks.

Scenario 67 now verifies actual rendered rules and unlocked controls, reloads the
old Options tab if the browser retains it, and commits then restores a real rule
toggle. A browser-closed old tab is recorded explicitly, not counted as a retained
tab reload. Native CI for this extension of the scenario is pending.
See [diagnosis and device acceptance](options-update-recovery.md).

## Options recovery candidate **5.5.8** (2026-11-03)

Node/API-model tests reproduce an initial rules view blocked by unanswered
telemetry or Pro guidance. They exercise the real independent bootstrap guard,
missing module startup, unavailable extension APIs, stalled reads, empty-list
controls, read-only connection checks, stale refreshes and cleanup. They do not
reproduce the reported Chromium update failure in a native browser.

Native acceptance remains required: leave Options open during a real extension
update, reload it, open it again through Popup, and check rule rendering and a
normal edit. If the browser leaves the page unavailable, expect persistent
recovery feedback rather than an empty rules section. Reload is user initiated;
restart advice is a fallback, not a diagnosis of the browser's internal cause.
The recovery script must remain a separate classic script in the store package.

## Daily Limit mode retention candidate **5.5.7** (2026-11-03)

Node/API-model regressions reproduce loss of spent time on Daily Limit → Always
or Schedule → Daily Limit, and during startup/update while another mode is selected.
They cover retained counters, active-time boundaries, allowance changes, list moves,
storage-failure recovery, deletion and the local-day reset. Current native CI and
real-device acceptance of this candidate remain required.

Device acceptance: accumulate two minutes, switch modes several times, then set
a one-minute Daily Limit (already exhausted) and a ten-minute limit (two minutes
still spent). Restart while Always/Schedule is selected and switch back to Daily
Limit; the spent time must remain. Time spent in other modes must not accrue.

Manual Android feedback on 5.5.6 confirmed accurate foreground accounting,
inactive-Always conversion and no extra blank tabs. The browser build was not
recorded; this feedback does not establish acceptance of the new retention fix.

## Android Daily Limit candidate **5.5.6** (2026-11-03)

Node/API-model regressions cover an inactive Always rule changed to Daily Limit,
foreground page visibility boundaries, missing Android window-focus events,
and exclusion of hidden time. The injected observer is exercised in an isolated
VM; these checks do not establish native Android timing. Current native CI and
real-device acceptance remain required after applying this candidate.

On a real device, edit an inactive Always rule into Daily Limit, save it, return
to an already-open matching page and time two minutes with the screen on.
Check usage, then compare visible intervals around screen-off. A Daily Limit
rule saved with the older hidden disabled flag needs one Edit → Save.
Also edit/save rules repeatedly and confirm no extension-created blank tabs,
and confirm an already-open blocked site closes. Desktop window protection
has separate model coverage and remains enabled.

## Interrupted mutations and native DNR continuity (tests only, 2026-10-28)

Scenarios 70–72 add two persistent owned-process SIGKILL/recovery checkpoints
and real HTTP main-frame navigation controls during edit, import and profile activation.
Inventory: **71 = 69 core + 1 overdue + 1 upgrade**.
See [scope, controls and remaining acceptance](mutation-recovery.md).

## DNR startup measurement (tests only, 2026-10-28)

Scenario 66 requires the first sampled navigation after a full browser restart
to be blocked before it reaches HTTP. CI samples after WebDriver attachment
and before extension UI. Set `BD_DNR_SESSION_RESTORE=1` for the earlier
navigation issued by a restored tab. See [scope and evidence](dnr-readiness.md).

## Logger and DNR diagnostics 5.5.5

`npm run check` includes logger storage-failure and stale-read regressions,
bounded DNR failure-stage fingerprints, recovery, consent and durable deduplication.
These are controlled Node/API-model checks. Native Firefox Android acceptance
and storage-failure reproduction remain separate device checks.

## Rule help and locales 5.5.4

Scenario 48 also exercises the native Popup help disclosure with Enter/Space and checks that its Settings action leaves Tab order when collapsed. Help starts collapsed on each new Popup. The Settings action uses the same navigation path as the header action.

## Focus sound timing 5.5.3

Scenarios 68 and 69 use fresh profiles to compare observed native playback with
a production preview that installs no Web Audio observer. Chromium navigation,
readiness and proof reads use the same native CDP channel with userGesture:false;
activation snapshots preserve the strict no-activation assertion. Firefox records
resume, native ended and close timing without replacing the original promises.
The new bounded runtime phase results distinguish resume/playback timeouts.

Current inventory: **67 = 65 core + 1 overdue + 1 upgrade**.
This local patch has model/syntax verification; new hosted native acceptance is
required. See [sound timing and evidence](../docs/focus-sound.md#553-cold-audio-and-native-evidence).

## Focus sound 5.5.0

At 5.5.0, scenario 68 added native audio for activation-free preview, one trusted Listen
click and real-alarm completion. That release inventory: **66 = 64 core + 1 overdue + 1 upgrade**.
See [behavior, verification limits and device acceptance](../docs/focus-sound.md).


## Native version update (tests only, 2026-10-26)

[Scenario 67](version-upgrade.md) installs the actual pinned 5.4.14 package and
updates it to the current package in the same persistent native profile. It
checks Focus, Pro, settings and spent Daily Limit. Current inventory:
**65 = 63 core + 1 overdue + 1 upgrade**. Before a complete local run, prepare
the previous package with `node e2e/prepare-upgrade-baseline.mjs` from the
repository root. The upgrade group requires Developer Edition/Nightly and
unsigned development packages; signed-XPI runs select `core` or `overdue`.

## CI readiness correction (tests only, 2026-10-26)

[Trace diagnosis and verification](ci-readiness-2026-10-26.md) cover the guarded Start/Stop transition. Runtime version remains 5.4.15.

## Overdue timers (tests only)

[Scenario 65](overdue-alarms.md) covers real process pause and native overdue alarms.
CI runs `core`, `overdue` and `upgrade` separately; required check `e2e` requires all three.
Runtime version remains 5.4.15.

## Blocking screens 5.4.15

[Scenario 64 and verification notes](blocking-pages.md) cover localized
blocking/redirect screens, pending/failed close requests, native keyboard retry,
real DNR navigation and safe fallback. That change covered **64 = 63 core + 1 overdue** Firefox Desktop scenarios.


Для сценарію 29 тест явно вибирає потрібну вкладку Options після дій native
toolbar, навіть якщо WebDriver уже зберігає її handle. Відтворення збою та
виправлення на Firefox 158.0b2, діагностика й межі
локальної перевірки описані в [Toolbar import focus](toolbar-import-focus.md).

## CI preparation budget (2026-10-23, tests only)

На `cb6c053b38374f21d83b95aeb2709c394c7cd635`
[run 39855086581](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/39855086581)
завершився як **cancelled** приблизно через 25 хвилин. Лог містить **40 PASS**,
без FAILED/BLOCKED; останній завершений сценарій — 41. Повного результату немає,
зокрема нові сценарії 50–51 не встигли виконатися. Звичайний Extension CI пройшов.

Підготовка apt/browser тривала від 21:10:44 до 21:21:08 UTC — понад 10 хвилин;
сам набір стартував о 21:21:08, а cancellation сталася о 21:35:56. Workflow мав
25-minute limit на весь job, включно з підготовкою. Час зупинки узгоджується з
цією межею, хоча лог не називає окрему причину cancellation. Це не свідчення
провалу assertion або зависання розширення.

Job тепер має 40 хвилин, а повний test step — окрему межу 25 хвилин. Це лишає
15 хвилин для setup/report overhead. Браузер, SHA-256 checks, усі 50 scenarios,
їхні внутрішні deadlines, assertions і retry policy збережені; fallback або
повторний запуск не додається. Семантика окремих job/step limits описана в
[GitHub workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax).
Потрібен новий headed CI: скасований run не став зеленим від зміни workflow.
Runtime, версія 5.4.3 і `update/update.js` не змінюються.

## Ітерація 5.3.29: повідомлення про збережені зміни

Popup, Options і Settings показують `ruleschangessavedpending`, якщо committed
mutation повертає `syncPending` або `dailyUsageSyncPending`. Rule Packs зберігає
лічильники й деталі результату разом із попередженням. Повторна мутація не
надсилається; persisted intent, password/revision guards і worker retry не змінені.
Додано 41 Node-регресію, включно з real production client/router/mutation/DNR
pipeline із контрольованою відмовою browser API та подальшим відновленням.
Це не native browser API execution. Native CI для 5.3.29 ще має пройти.
У browser smoke перевірити читабельність повідомлення в Popup і Settings та
звичайне підтвердження успіху без pending flags. Відмову DNR перевіряти лише
в ізольованому тестовому профілі.

## Ітерація 5.3.28: Focus Stop

Stop повертає явний pending status за відмови DNR, а Popup показує наявне
локалізоване повідомлення й оновлює збережений стан. Лічильник focus_stopped
рахує тільки збережений перехід активної сесії в неактивну. Додано 19 worker/UI
регресій для повторних Stop, природного завершення, scheduled occurrence,
помилок звітування, відновлення DNR та конкурентного Start.

E2E target автоматично читається з manifest.json і тепер дорівнює 5.3.28.
Підтверджено native CI для 5.3.28 (Firefox Desktop 46/46: https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/39152969094).

Попередня ітерація 5.3.27 синхронізує DNR після завершення install/update initialization,
включно з внутрішнім відновленням денних бюджетів при canonical rules. Шість
нових production-worker регресій перевіряють durable remaps, mixed-v1 counters
і expired-day cleanup на обох lifecycle events. Загальна логіка відповідає
Chromium. Firefox-specific startup/consent та native assertions збережені.

Попередній native E2E на commit `cf39b229a1ebbdada2226665454653b70353449b`
[38409810175](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/38409810175)
був зеленим. Для 5.3.28 потрібен новий прогін після коміту.

Окремий Selenium/WebDriver runner для нативного Firefox. Він відповідає
основним сценаріям Chromium E2E та окремій перевірці Firefox consent. Використовує Firefox event page, `browser.*`,
`moz-extension://` і WebDriver BiDi. Playwright Firefox не використовується
для встановлення WebExtensions.

У 5.3.20 виправлено відкладений autofocus у Options і застарілі
refresh/callback вставлення рядків у Popup. Підготовлене покриття не означає успішного E2E:
фактичний результат кожного запуску міститься в `results.json`.

## Повний запуск

Потрібні Node.js >=22, Firefox Developer Edition або Nightly, geckodriver
і OpenSSL 3 на PATH. `BD_OPENSSL` задає абсолютний шлях до OpenSSL, якщо
його немає на PATH; для Git for Windows це може бути
`C:\Program Files\Git\usr\bin\openssl.exe`.
CI закріплено на Developer Edition 158.0b2 та geckodriver 0.37.1 із перевіркою
SHA-256 офіційних завантажень. Selenium 4.50.0 і fflate 0.8.2 закріплені lockfile.

```bash
cd e2e
npm ci
export BD_FIREFOX_BINARY=/absolute/path/to/firefox
export BD_GECKODRIVER=/absolute/path/to/geckodriver
npm run test:list
npm run test:headed
```

Приклад PowerShell для Developer Edition:

```powershell
cd e2e
npm ci
$env:BD_FIREFOX_BINARY = 'C:\Program Files\Firefox Developer Edition\firefox.exe'
$env:BD_GECKODRIVER = 'C:\Tools\geckodriver.exe'
$env:BD_OPENSSL = 'C:\Program Files\Git\usr\bin\openssl.exe'
npm run test:headed
```

Указуйте свої фактичні шляхи. Runner створює новий профіль для кожного
сценарію й видаляє його після перевірки. Особистий Firefox-профіль не
використовується. Для 05/06/20 зберігається той самий тестовий профіль між
двома процесами браузера; додаток після restart не перевстановлюється.

За замовчуванням `BD_INSTALLATION=persistent`. Для unsigned test XPI runner
ставить `xpinstall.signatures.required=false` тільки в новому тестовому
профілі. Це офіційно підтримуваний режим розробки в Developer Edition/Nightly;
звичайний Release Firefox його не підтримує. Захист процесів браузера й
ізоляція sandbox не вимикаються.

Звичайний Firefox Release може виконати `core` та `overdue` із підписаним AMO XPI
поточної цільової версії: установіть `BD_SIGNED_XPI=/absolute/path/to/target.xpi`
та виберіть відповідний `BD_E2E_GROUP`.
Цей файл є фактичним target для всіх сценаріїв; `BD_EXTENSION_PATH` тоді
не використовується. Runner перевіряє version, ID та event-page manifest,
але підписаний XPI може мати інші runtime-байти. Саме його потрібно
зазначати як протестований артефакт.

Для unsigned XPI у Release можливе `BD_INSTALLATION=temporary`, але
05/06/20 отримають статус `blocked` і весь набір поверне exit code 1.
Тимчасове встановлення не підміняє перевірку restart повторним встановленням
додатка чи збереженням storage через спеціальні keep-on-uninstall prefs.

```bash
npm run test:headed
npm test -- --filter=05
npm test -- --max-failures=1
```

`--filter` приймає ID або частину назви. Відфільтрований запуск має
`completeSuite=false`; його результат не підтверджує весь набір.
Повний набір із нативним consent prompt запускайте у headed Firefox.
CI використовує `xvfb-run -a npm run test:headed`; на Linux без GUI потрібні
`xvfb` та `xauth`. Headless можна використовувати для окремих сценаріїв,
але він не підтверджує взаємодію з видимим системним permission panel.

## Відповідність Chromium

| ID | Спільний сценарій | Перевірка Firefox |
| --- | --- | --- |
| 01 | Два Options, одночасні додавання | Два нативні runtime callers, обидва UI, унікальні ID, DNR і redirect |
| 02 | UI split спільного Daily Limit | 840 секунд збережено, старий scoped key прибрано, обидва UI, реальний redirect |
| 03 | Stale split/move з v1 до migration | Одна з двох дій з однаковою revision відхиляється; після refresh/retry обидва assignments успадковують 840 секунд |
| 04 | UI delete та JSON import | Нативний file input, usage cleanup, обидва Options, DNR і navigation |
| 05 | Durable remap journal після restart | Чистий restart того самого профілю, recovery й exhausted budget |
| 06 | Mixed v1/scoped startup migration | max legacy/scoped після restart, DNR і blocked reason |
| 07 | Foreground accounting та deadline | Справжній час, видима вкладка й нативний `browser.alarms` |
| 08 | Hidden/foreground resume | Нативна visibility, 6 секунд pause й 2 секунди resume |
| 09 | Activation у процесі verification | HTTP mock утримано, Free діє, paid відхилено до commit, UI оновлюється |
| 10 | UI logout без reload | Обидва Options стають Free, наступний paid intent відхилено, basic block працює |
| 11 | Paid commit перед logout | Нативний `storage.onChanged`, порядок rules→Free без штучного manager hook |
| 12 | Trusted Legacy після logout | Збережена installationDate, paid controls і Daily Limit залишаються доступними |
| 13 | Тимчасовий verification HTTP 500 | Pro/key збережено, наступний paid intent працює |
| 14 | Payment suspension → manual recovery | Та сама збережена ліцензія; General лишається активним, cross-list Focus DNR відновлюється до відповіді, два Options стають Pro |
| 15 | Payment suspension → native alarm | Справжній `check_pro_expiry` alarm і HTTP mock; key, rules, profiles, settings збережено, інший профіль знову блокується |
| 16 | Deferred DNR sync → native retry | Oversized fixture перевищує фактичний browser capacity; `syncPending=true` і Pro/key збережено; після виправлення fixture нативний `update_scheduled_rules` відновлює DNR |
| 17 | Native consent deny → grant | WebDriver активує справжні кнопки Firefox prompt клавішею Space; denial не надсилає key і зберігає Pro, grant відкриває verification без telemetry consent |
| 18 | Readers: delete/import × 3 | Три послідовні цикли без retry сценарію; два Options і Popup, usage/journal cleanup, DNR і navigation |
| 19 | Readers: concurrent/chained move | Два незалежні move, потім fresh move; прийняті й сторонній бюджети збережено, усі три UI та DNR узгоджені |
| 20 | Readers: expired-day restart | Учорашній usage + pending remap; чистий restart, сьогоднішній бюджет, UI/DNR та облік нового foreground segment |

01/03 використовують одночасні runtime messages з двох справжніх Options,
а не одночасні фізичні натискання. UI add/edit/delete/import та Pro actions
в інших сценаріях виконуються нативними WebDriver clicks/keys/select/file input.
BiDi reads та runtime calls адресуються конкретній сторінці й не активують
вкладку: accounting polls не забирають foreground у сторінки, що вимірюється.
Для foreground та UI-кліків використовується classic WebDriver
`switchTo().window()`: Firefox BiDi не підтримує activation для privileged
`moz-extension:` сторінок.
Після закриття початкових вкладок runner вибирає живу probe-вкладку.
Якщо Classic WebDriver має discarded current context, `NoSuchWindowError`
дозволяє перейти до цільової вкладки; інші driver errors не перехоплюються.
Після активації Options runner чекає 500 мс без DOM-змін у таблиці та
списку профілів: `visibilitychange` запускає асинхронний refresh. Observer
лише читає зміни й не підміняє production callbacks. Повторне натискання
дозволене тільки після `StaleElementReferenceError`, коли WebDriver відхилив
дію до її виконання; максимум три спроби, кожна відображена у `uiRetries`.
Успішні кліки та сценарії не повторюються.
Для controls усередині Pro-панелі native click також чекає завершення
CSS-анімації `max-height` і повного розгортання контейнера. Наявність кнопки
в DOM сама по собі не означає, що Firefox може прокрутити її у видиму область.
Очікування читає geometry/animations, після нього виконується один native click.
`clickUnsettled`/`activateUnsettled` keyboard-focus regression лишаються без цієї паузи.
Delete/import перевіряє завершення usage cleanup окремим bounded poll:
спостереження rules/DNR storage ще не означає завершення post-commit задач.

## Календарний smoke (32–34)

Повний CI-набір містить 41 Firefox Desktop сценарій. Окремий Linux запуск:

```sh
xvfb-run -a npm run test:headed -- --filter='calendar smoke'
```

32 змінює процесний `TZ` з UTC на UTC+1 через чистий restart того самого
профілю: key та revision незмінні, absolute start інший. Старий Skip має
повернути `schedule_changed`, storage не змінюється, alarm переозброєно.
33 змінює UTC−12 на UTC+14: локальний occurrence key також змінюється.
Обидва сценарії перевіряють свіжий Skip через UI і його збереження після
наступного restart без повторного seed. TZ передається в середовищі
geckodriver та `moz:firefoxOptions.env`; перевіряється фактичний TZ процесу
Firefox. Date/Date.now та browser API залишаються нативними. Timezone
і offset звіряються в Options та справжній Firefox event page.

34 імпортує production `focusSchedule.js` у реальний браузер із процесним
`TZ=America/New_York`. Фіксовані instants є аргументами календарного модуля:
gap 02:30 пропускається, fold 01:30 має один key/start, handled і skipped
key ведуть на наступний тиждень. Це native Date/Intl integration, а не
очікування живого DST чи перевірка доставки alarm під час DST.
Покриття процесного TZ наразі призначене для Linux CI; інші OS потребують
окремого підтвердження. Невідповідність timezone в будь-якому realm є падінням.
32–34 потребують persistent installation; temporary має статус blocked.

## Daily Limit day-boundary smoke (35–36)

Повний набір реєструє ще два persistent сценарії. Окремий Linux запуск із
каталогу `e2e`:

```sh
xvfb-run -a npm run test:headed -- --filter='day-boundary smoke'
```

| ID | Native перевірка |
| --- | --- |
| 35 | Timezone змінюється, локальний day key залишається: journal одноразово переносить фактично накопичений foreground usage; exhausted budget і native DNR зберігаються після двох restart. |
| 36 | Date-line A-to-B-to-A: старі counters та journal з активним lastSample очищуються при зміні дня; новий foreground segment обліковується окремо; повернення до попереднього дня не відновлює жоден старий бюджет. |

В обох сценаріях Date/Intl перевіряються в Options і background. Один
disposable profile та storage marker переживають кожний restart без reseed.
Два Options і Popup reader показують committed assignments, точні budgets
та exhausted state; справжня navigation перевіряє DNR. Native recovery alarm
має бути відновлений. У 35 foreground segment завершено перед restart, тому
usage після recovery мусить збігтися точно; це не перевірка suspend активного
segment. У 36 збережений lastSample походить із фактичного активного segment.

Pending journal — durable post-commit fixture, записаний через native storage,
а не штучно індукований crash між production writes. Day key змінюється через
process TZ при clean restart, без Date override чи ручного виклику listener.
Жива північ, timezone change без restart, короткий suspend активного segment,
automatic idle unload і Android suspend/resume залишаються окремими кроками.

## Scheduled Focus expiry smoke (37–38)

Ці два persistent сценарії затримують **повернення** одного справжнього API
в background після його виконання. 37 утримує session read до durable claim;
38 утримує завершений claim write. Нативний Scheduled Focus alarm доставляється
у хвилинному occurrence; Date/Date.now/Intl та результати API не підміняються.
Тест чекає фактичного endTime, звільняє delivery і ставить незмінений save у
production transition queue як barrier завершення reconcile.

| ID | Обов’язкова перевірка |
| --- | --- |
| 37 | Після expiry немає handled key, жодної transient Focus activation чи Focus DNR; наступний occurrence має точний native alarm. |
| 38 | Claim уже збережений перед hold; після expiry немає transient Focus/DNR; той самий claim і schedule переживають restart профілю без reseed. |

Спостерігач записує storage write/commit, справжні storage.onChanged, native
DNR update arguments і rules після commit, доставлені alarms та час gate.
Позитивний контроль через ручний Focus start/stop мусить показати activation
обом спостерігачам до очищення history для основного сценарію. Перевіряється
вся history, а не лише фінальний eventually. Browser API errors лишаються
помилками; held delivery та observers відновлюються у finally.

Background heartbeat читає справжній storage під час контрольованого wait.
Це перевірка expiry всередині живого background, а не automatic idle unload,
OS suspend/resume, зміна timezone під час wait або Android. Restart чистий;
history стосується індукованого wait до закриття браузера. Після restart
перевіряються durable claim, schedule, Focus state, DNR, alarm і navigation.
Окремий timeout 240 секунд охоплює native запуск, до 75 секунд до start,
хвилинний occurrence та restart; retries вимкнено.

Окремий Linux запуск із каталогу `e2e`:

```sh
xvfb-run -a npm run test:headed -- --filter='scheduled expiry smoke'
```

## Межі перевірки

Початкові rules/credentials/usage/journal задаються через справжній
`browser.storage`. Нативні runtime, storage, DNR, tabs, scripting, alarms, permission API та
реальний годинник не підмінюються. Для кнопок системного consent prompt runner
використовує Firefox chrome context через geckodriver `--allow-system-access`.
Клавіша Space через WebDriver адресована справжньому HTML `buttonEl` усередині
`moz-button`; перед введенням перевіряються visibility та enabled, після нього —
trusted click від клавіатури. Pointer hit test не використовується для окремого
віджета popup. Import confirm приймає нативний `unhandledPromptBehavior=accept`;
BiDi-подія лише записується, без повторної команди `handleUserPrompt`.
Це привілейований доступ лише до нового тестового профілю на loopback;
особистий браузер не підключається. Browser sandbox залишається увімкненим.
09/13/14–16 приймають фактичний prompt; 17 перевіряє відмову та наступну згоду.
Старі Firefox без native data-collection consent не є цільовим середовищем
цього desktop набору; legacy fallback лишається в Node regression suite.

Синтетичні `.bd-e2e.test` HTTP-сторінки та незмінений verification URL
`https://blockdistraction.com/api/verifyKey` обслуговує локальний HTTP/HTTPS
проксі на `127.0.0.1`. HTTPS CONNECT допускається лише для
`blockdistraction.com:443`; TLS-сервер приймає тільки точний verification
path. Інші адреси відхиляються, пересилання назовні відсутнє, зокрема на
startup і restart. Background `fetch`, DNR та HTTP/TLS залишаються нативними.

OpenSSL створює окремі CA та server key/certificate для кожного тимчасового
сценарію. Runner імпортує CA через Firefox chrome context лише до нового
тестового профілю й перевіряє її SSL trust. `acceptInsecureCerts=false`;
перевірка TLS hostname та certificate chain не вимикається. Профіль, ключі
та CA видаляються після сценарію, у системне сховище CA не додається.

Проксі читає фактичний JSON POST і перевіряє точні dummy key
`BD-E2E-VALID-KEY` та target manifest version. `verificationCalls` записуються
до відповіді сервера, тож hold/release перевіряє справжнє очікування HTTP.
Відповіді 200/500 та recovery задає scenario handler. Невідповідний payload
є помилкою набору. TLS handshake errors додаються до діагностики.

BiDi використовується для читання сторінок, runtime calls та діагностики UI;
network interception і підписка на network events відсутні. Firefox BiDi
не забезпечує interception background WebExtension requests, а його
`context is null` відомий у Mozilla bugs 2048133/2049350. Production backend,
реальні ліцензії, Paddle та купівлі цим набором не перевіряються.

05 починається із заданого durable post-commit/pre-recovery journal і
перевіряє чистий restart, а не штучно викликаний crash. Сценарій 39 окремо
перевіряє автоматичне idle-вивантаження Firefox event page; Scheduled Focus
crash tradeoff не перевіряється. H1 stale post-commit prune у production залишається
непідтвердженим; цей E2E-патч не є доказом його досяжності.

Popup у 18–20 — справжня `index.html` сторінка розширення у вкладці. Це
не перевірка lifecycle toolbar Popup. Expired-day fixture не замінює Date
та не доводить живу північ. 35–36 перевіряють process timezone restart із
foreground usage/pending remap; live timezone change всередині pending API
wait не покрита. 32–34 перевіряють календар Scheduled Focus.

Firefox Android потребує окремого ручного проходу. Desktop Firefox E2E
не підтверджує Android, Chromium, Edge або Kiwi.

Deferred-sync сценарій перевіряє реальний browser capacity через oversized
fixture, а не всі можливі API rejection чи OS failure. Ані DNR methods, ані
alarm delivery не замінено doubles. Наступний retry — фактичний native alarm,
запланований у тимчасовому профілі, без виклику production listener вручну.

## Автоматичне idle-вивантаження Firefox event page (39)

Сценарій закриває всі extension views, включно зі службовим Popup reader,
і залишає одну вкладку `about:blank`. Marionette читає лише браузерний
parent process: `WebExtensionPolicy` та observer
`extension:background-script-status`. Toolbox не під'єднується;
`terminateBackground`, restart, heartbeat, extension API polling та зміна
`extensions.background.idle.timeout` під час idle не використовуються.

Focus починається через справжній UI за 6–10 секунд до native minute tick.
Після tick лишається понад 45 секунд до `end_focus_session`, який має бути
раніше кожного іншого native alarm. Потрібні natural unload через 25–45
секунд, спостережуваний `stopped` без views щонайменше секунду та перший wake
не раніше Focus alarm і до наступного конкурентного alarm. PID, справжній
шлях профілю та keeper не змінюються. Несподіваний wake або відсутній unload
падають, а не перетворюються на чистий restart.

До відкриття UI read-only snapshot із native storage.local/session та DNR
backend мусить показати завершений Focus, DNR `[21]`, незмінні 840 секунд,
rules/profiles/revisions і порожній remap journal. Це перевірка eventual
завершення cold handler; вона не доводить відсутності коротких stale-станів
усередині handler. Після wake новий background global не містить sentinel,
а native session storage його зберігає. Reopened Options/Popup reader,
alarms, credentials та реальна blocked/allowed navigation теж перевіряються.
Це Popup reader у вкладці; toolbar Popup покрито окремими сценаріями.

`native-idle-wake.json` зберігає timestamp history, parent-state samples,
native alarms, PID/profile, cold state та identity до/після wake; файл
записується й при падінні. Observer прибирається у `finally`. Node-тести
перевіряють protocol model для pinned background, раннього stop/wake,
відсутнього wake, конкурентного alarm, заміни браузера/профілю/keeper та
помилок спостереження. Вони не замінюють native сценарій.

Запуск із каталогу `e2e`:

```sh
xvfb-run -a npm run test:headed -- --filter=39
```

Офіційний контракт і релевантна історія:

- https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Background_scripts
- https://extensionworkshop.com/documentation/develop/debugging/
- https://searchfox.org/firefox-main/source/toolkit/components/extensions/parent/ext-backgroundPage.js
- https://bugzilla.mozilla.org/show_bug.cgi?id=1905505 — native wake/idle timer bug, виправлений у Firefox 129 та ESR 128.

Новий сценарій не підтверджує Firefox minimum 113, Android 120, macOS,
OS suspend/resume або живу зміну дня. Runtime та source version 5.3.20
не змінено.

Підготовлений патч до `fbed5432be3465747c0fedf409a36ddf5349099f` пройшов
`npm run check`: 1560/1560 та extension validation. Новий сценарій пройшов
окремо у headed Linux Firefox 158.0b2/geckodriver 0.37.1: unload через
30 секунд, wake через 50.873 секунди, global очищено, session збережено.
Native fault control із навмисно пропущеним durable завершенням Focus
упав на cold-state assertion до відкриття UI. Під час підготовки виправлено
десеріалізацію session holder у probe зі збереженням його native даних;
початкові падіння probe не були runtime-регресією. Після коміту
`201ec6480645bb3efdf6140bda3b60b5b5f5378e` повний native CI
`37848223306` підтвердив 38/38, усі 38 bodies виконані; Extension CI теж зелений.

## Жива зміна локального дня під час durable remap wait (40)

Один Firefox-сценарій змінює нативний Date/Intl timezone у живому background
та reader views, поки delivery завершеної native journal write ще утримано.
Delete Study — справжній runtime intent з Options: обидві Daily Limit
assignments і active profile уже durably переміщено в General, journal
містить дві remap-записи, а storage ще має старі 120/840 секунд і справжній
активний `35:list-1` sample. Сам native `storage.local.set` виконується;
wrapper затримує лише Promise completion, не підміняє дані чи API errors.

Спочатку same-day позитивний контроль проходить той самий wait і зберігає
840 секунд, remap та foreground usage. Основний прохід змінює timezone
з GMT−12 на GMT+12: date key змінюється при тому самому `Date.now`, background
global, BrowsingContext, PID і профілі. Native recovery мусить очистити
старий exhausted budget; native foreground events починають і закривають
новий короткий segment. A→B→A не відновлює старі counters/assignment keys.
Перевіряються usage-write history, порожній journal, DNR, Options/Popup
reader та справжня allowed navigation на раніше exhausted URL.

Firefox BiDi `emulation.setTimezoneOverride` застосовується до reader tabs
через `userContexts: ['default']`, але в перевіреному Firefox 158 не зачіпає
приховану event page; її context ID через цей command повертає `no such frame`.
Для event page Marionette у browser chrome встановлює Gecko
`BrowsingContext.timezoneOverride` — те саме нативне поле, яке пише BiDi.
Date/Date.now та Intl залишаються native; їхні фактичні offset/date key
перевіряються до та після переходу. Override прибирається у `finally`.

Це **native timezone emulation**, а не зміна OS timezone, рух системного
годинника, жива північ, DST alarm delivery або OS suspend/resume. Extension
views тримають event page живою; idle unload покрито сценарієм 39. Цей
сценарій не перевіряє Scheduled Focus API wait, Android, macOS або minimum
Firefox 113. Runtime та source version 5.3.20 не змінено. Читачі/DNR
перевіряються після завершення recovery; короткий stale render під час
самого переходу не виключено. Usage-write history окремо відхиляє replay
старого дня або бюджету після переходу.

`native-live-day.json` записує clocks, native context/PID, durable journal
snapshot, API gate/stack, same-day control, usage writes та фінальні стани.
Node-тести probe перевіряють commit до gate, native error propagation,
passthrough інших writes та відновлення pending delivery у cleanup.

Запуск із каталогу `e2e`:

```sh
xvfb-run -a npm run test:headed -- --filter=40
```

Підготовлений патч до `201ec6480645bb3efdf6140bda3b60b5b5f5378e`:
1563/1563 та extension validation. Новий native сценарій пройшов окремо
в headed Linux Firefox 158.0b2/geckodriver 0.37.1. Native fault control,
який навмисно зберігає old-day budget/sample у normalization, упав на
`old exhausted budget is cleared after native journal recovery` (840 ≠ 0).
Повний native CI `37907084798` на
`21de3b61aaeff18bba763ae95318aa9ae36522c1` підтвердив 39/39,
усі 39 bodies виконані.

Офіційні джерела механізму та меж:

- https://www.w3.org/TR/webdriver-bidi/#command-emulation-setTimezoneOverride
- https://bugzilla.mozilla.org/show_bug.cgi?id=1978027 — BiDi timezone override, Firefox 144.
- https://github.com/mozilla-firefox/firefox/blob/main/remote/webdriver-bidi/modules/root/emulation.sys.mjs
- https://github.com/mozilla-firefox/firefox/blob/main/remote/webdriver-bidi/modules/root/_configuration.sys.mjs

## Кілька native alarms після idle unload (41–42)

Два сценарії починають ручний Focus через UI, зберігають durable schedule
fixture і через справжній `browser.alarms.create` призначають один timestamp
для `end_focus_session`, `start_scheduled_focus` та `update_scheduled_rules`.
Minute alarm залишається періодичним. У 41 timestamp збігається з реальним
кінцем хвилинного Focus; у 42 це completion fixture зі старим timestamp,
ранішим за кінець новішої трихвилинної Hardcore-сесії. Порядок створення
alarms між сценаріями різний; assertion не вимагає певного порядку доставки.

Усі extension views закриваються, залишається `about:blank`. Потрібні
автоматичний unload із незмінним idle timeout 30 секунд, спостережуваний
`stopped` без views та перший wake на timestamp batch до сторонніх alarms.
PID, профіль і keeper незмінні. Немає restart, debugger, heartbeat,
ручного виклику alarm listener чи extension API polling під час idle.

Parent observer додається до вже кешованого native alarm API, а не до
extension `onAlarm`. Він записує реальну послідовність native timer callbacks.
Окремий parent storage observer десеріалізує справжні committed зміни.
Observer native DNR manager викликає оригінальний `setDynamicRules` і
синхронно записує кожний застосований ruleset, зберігаючи його return value;
Promise delivery та timer dispatch не затримуються. До основного проходу
обидва observers мусять побачити справжню UI activation і Focus DNR.
Observers переживають unload та прибираються у `finally`; недоступний native
backend чи втрачений observer — помилка, без fallback на mock events.

| ID | Cold state та вся спостережувана history до відкриття UI |
| --- | --- |
| 41 | Прострочена schedule occurrence не активується й не отримує claim. Старий Focus durably завершується один раз; completion count збільшується на один, кожний cold DNR commit має лише exhausted Daily Limit `[21]`, наступна occurrence має точний alarm. |
| 42 | Stale completion не записує нічого у новішу ручну Hardcore-сесію. Поточна schedule occurrence отримує один durable claim без activation; кожний cold DNR commit зберігає Focus `[21,22]`, completion count незмінний, справжній session end і наступна occurrence переозброєні. |

В обох випадках 840 секунд, порожній journal, rules/profiles/revisions та
native session token зберігаються. Новий background global втрачає memory
sentinel. Після cold assertions reopened Options/Popup reader і справжня
blocked/allowed navigation підтверджують стан; повторне читання UI не
повторює claim чи activation. Popup тут — reader у вкладці.

`native-alarm-wake.json` містить native delivery order, parent lifecycle
samples, позитивний контроль, storage/DNR history, cold state та alarms.
Він зберігається і при падінні. Protocol-model тести окремо відхиляють
коротку activation, overwrite ручного Focus, неправильний DNR ruleset чи
втрату budget, навіть якщо фінальний snapshot уже правильний.

Запуск із каталогу `e2e`:

```sh
xvfb-run -a npm run test:headed -- --filter='native alarm batch'
```

Це справжні browser timers після автоматичного event-page idle, без зміни
годинника чи навмисного утримання callback. OS sleep/resume та накопичення
alarms під час сну цим не перевірені. Native сценарії записують фактичні
три delivery; усі 24 перестановки чотирьох overdue alarms, включно з
Daily Limit deadline, залишаються окремими production-module API-model
тестами. Повний CI на базі `21de3b61aaeff18bba763ae95318aa9ae36522c1`
підтвердив попередні 39/39; новий набір має 41 сценарій і потребує CI після
коміту. Runtime і source version 5.3.20 не змінено.

Первинні джерела для native observer та меж контракту:

- https://github.com/w3c/webextensions/issues/1107 — порядок overdue delivery обговорюється; гарантія порядку для однакових timestamps не встановлена.
- https://searchfox.org/firefox-main/source/toolkit/components/extensions/parent/ext-alarms.js
- https://searchfox.org/firefox-main/source/toolkit/components/extensions/ExtensionCommon.sys.mjs
- https://searchfox.org/firefox-main/source/toolkit/components/extensions/ExtensionStorageIDB.sys.mjs
- https://searchfox.org/firefox-main/source/toolkit/components/extensions/ExtensionDNR.sys.mjs

## Результати й CI

`results.json` містить `passed/failed/blocked/not-run`, `bodyStarted`, phase,
помилку, target і browser capabilities. У `test-results/<ID>/` зберігаються
geckodriver logs, screenshots Options, final state, HTTP mock events та
JavaScript/fixture errors та фактичні verification POST payloads. `driverPorts`
записує різні порти WebDriver, Marionette і BiDi. Вони виділяються одночасно
на loopback перед запуском через публічний Selenium `DriverService`; це
усуває вибір одного порту для HTTP geckodriver та BiDi WebSocket. Після restart є артефакти до й після нього.
Це Selenium diagnostics, а не Playwright trace viewer archive.

`BD_E2E_RESULTS` і `BD_E2E_JSON` задають інші місця результатів.
`BD_EXTENSION_PATH` вибирає unpacked AMO runtime target;
`BD_EXPECTED_VERSION` за замовчуванням береться з `manifest.json` поточного checkout.
Runner і перевірка пакета використовують одне значення з `target-version.mjs`.
Для підписаного XPI іншої версії override задають явно; це не підтверджує
сумісність сценаріїв із тією версією.

Помилка setup зупиняє решту набору як `not-run`. `blocked` чи `failed`
повертає exit code 1. Повне green можливе лише коли всі 42 scenario bodies
виконані та пройшли. Запуск із `--filter` повертає результат тільки вибраних
сценаріїв. GitHub workflow `e2e-firefox.yml` запускається для pull request, push у `main`
та вручну через **Actions → Firefox Desktop extension E2E → Run workflow**.
Він збирає й перевіряє AMO runtime через `npm run package:amo`, зберігає
діагностику на 14 днів і нічого не публікує. Окремий **Extension CI** зберігає
AMO upload ZIP, checksum і build metadata на 30 днів.

Офіційні джерела:

- https://firefox-source-docs.mozilla.org/testing/geckodriver/Flags.html
- https://www.selenium.dev/selenium/docs/api/javascript/firefox.js.html
- https://www.w3.org/TR/webdriver-bidi/
- https://firefox-source-docs.mozilla.org/testing/geckodriver/Profiles.html
- https://extensionworkshop.com/documentation/develop/testing-persistent-and-restart-features/
- https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/

- https://bugzilla.mozilla.org/show_bug.cgi?id=2049350
- https://bugzilla.mozilla.org/show_bug.cgi?id=2048133
- https://github.com/mozilla-firefox/firefox/blob/main/security/manager/ssl/nsIX509CertDB.idl


## Перші content messages після event-page idle unload (43)

Один новий native сценарій: загалом 42 tests, IDs не є кількістю тестів.

Сценарій також читає native Firefox ExtensionActivityLog у parent process:
рівно п’ять background runtime.onMessage callbacks із точними payload, sender
extension ID, producer URL і main-frame ID. Firefox передає payload/MessageSender;
Chromium ActivityLog має інший формат, тому його selector тут не використовується.
Parent callback із кешованого native alarms API записує всі фактичні deliveries.
Warm message та справжній minute alarm — позитивні controls перед idle; жоден
alarm після native history marker не має передувати завершенню first replies.
Timestamp message-події походить із native log, а не часу пізнішого читання Node.
Читання журналу не викликає extension API та не будить event page; observers
видаляються у finally, повна історія зберігається й при падінні assertion.


Durable fixture: Daily Limit 21 із 840 seconds, правило 22 у неактивному Study,
ручна 10-minute Hardcore Focus через справжній Popup reader UI, disabled
Scheduled Focus revision 7 та явно збережені ненульові generation/rule/list
revisions. Metadata і schedule записано справжнім storage.local API; це fixture,
а не імпорт або crash між writes. Production runtime і version 5.3.20 незмінні.

Після справжнього minute tick залишено лише HTTP producer із content script,
інжектованим native scripting.executeScript. Він не викликає runtime API до
явного trigger. Сценарій спочатку підтверджує automatic unload із native default
idle interval та sustained stopped/absent стан щонайменше 1 second. Жодного
readiness ping, reload, terminate або примусового restart перед cold request.

П’ять повідомлень надсилаються одним synchronous burst, без await між sends,
таймера або retry: check_pro_status, focus_schedule_get, валідний rename Study,
rename Work із застарілою generation, rename Work із застарілою list revision.
Усі перші callbacks мають завершитись до кожного native alarm. Перевіряються
саме початкові packets: paid true, schedule config/revision 7, повні rules/list
дані й успішний валідний intent, точний rules_state_changed для обох stale
intents. Пізніший правильний state не може виправити неправильну першу відповідь.

До відкриття читачів cold storage/DNR мають зберегти Focus, 840 seconds, порожній
journal, generation/rule revisions і всі незмінені list revisions. Лише rename
Study змінює name та його revision. JS global sentinel губиться, native session
sentinel і той самий process/profile зберігаються. Потім reopened Options/Popup
reader та реальна навігація перевіряють чинний Focus і exhausted budget. Це reader
у вкладці; справжній toolbar Popup покрито іншими сценаріями.

Node controls відхиляють pinned background, early/competing wake, відсутній
producer, погані first replies, прийняті stale intents і retry. Окремі два
production-worker тести (із контрольованими storage API waits) надсилають перший
burst без warm-up intent і під час утриманого startup; listener мусить лишити
канал відкритим, не відповідати default state до read completion і повернути
правильні дані. Це production modules із model APIs, не native browser proof.

Native cold wake перевіряє повторний module/context startup від message після
idle, а не browser runtime.onStartup overlap, install/reload registration gap,
OS suspend/resume, Android/macOS або весь проміжний state history. Для browser
onStartup overlap окремо наведено контрольований production-module тест. Додані
сценарії не підміняють Date, API results або browser alarm delivery; retries 0.

Marionette browser-chrome observer стежить за extension:background-script-status,
state/views і process/profile, без background toolbox чи extension API polling.
Після stopped interval лише ordinary HTTP page отримує BiDi evaluation, що
тригерить його content script. Native parent event мусить показати рівно один
wake між trigger та останнім first reply. До reopened UI storage/session/DNR
читаються безпосередньо з native parent backends. Worker-specific CDP helpers
із Chromium сюди не переносяться.

Артефакт: native-cold-message.json та coldMessage у results.json містять native
samples/events, first replies, before/cold state й втрачений global sentinel.

```sh
cd e2e
node runner.mjs --headed --filter=43 --max-failures=1
```

Офіційний опис event-page lifetime:
https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Background_scripts


## Два native вікна та перенесення вкладки (44)

База `df8861d0b4279619ccdc46edccc90a892378ec8f` має успішний повний native CI: 42/42.
Цей патч додає один сценарій: новий список містить **43 tests**; кількість
не дорівнює найбільшому ID. Додавання до списку не є native виконанням.

Дві вкладки можуть бути `active` одночасно в різних нормальних вікнах.
У headed Firefox 158.0b2 обидва їх документи також `visible`, хоча лише
один має document/window focus. На незміненому Firefox tracker фонове
завантаження B durably змінює власника segment з A на B при незмінному
фокусі A. Tracker тепер запитує поточну active вкладку через
`lastFocusedWindow: true`; event hint зберігає свій URL лише коли
збігаються і `tabId`, і `windowId` поточної вкладки. Це виправлення
підтвердженого Firefox runtime failure; аналогічна гілка Chromium має
production-module regressions і потребує свого native CI.

Сценарій використовує справжні `windows.create({tabId, focused:false})`,
`windows.update({focused:true})`, `tabs.move`, `tabs.update`, native Date,
visibility, alarms, storage і DNR. Вкладки спостерігаються за native ID
через `scripting.executeScript`, без припущення про збереження CDP/BiDi
page context після перенесення. Перевіряються реальні onDetached/onAttached
з тим самим tabId, обидва windowId та справжні onUpdated completions.

У трьох стабільних фазах фонове завантаження відбувається після 2.2 секунди
реального foreground часу. Кожний спостережуваний durable usage write
зберігає foreground owner і точний budget іншого вікна. Позитивний контроль
вимагає приросту foreground usage, видимого unfocused документа в іншому
вікні та незмінного реального фокусу. Приріст обмежений одним elapsed
timeline; історія ніколи не зменшує counters. Модельні fault controls
відхиляють transient wrong owner навіть при правильному фінальному стані,
inactive charge, дублювання часу й втрату budget.

Після native deadline вичерпана вкладка A закривається production cleanup,
обидва вікна залишаються відкритими, а B не втрачає budget. Options та
Popup **reader у вкладці** показують точні persisted usage/minutes. Нова
навігація A справді отримує `blocked.html?reason=daily_limit`, B залишається
дозволеною. Це не додаткове покриття toolbar Popup.

Linux/Xvfb потребує нормального window manager: використовуємо наявний
або власний Openbox, який завершується після тесту. Headless не проходить
передумову native focus. Перехід фокусу може містити WINDOW_ID_NONE,
тому вимірювана фаза починається після native focus/state та 200 ms без
нових спостережуваних подій; після background load також чекаємо його
реальний completion і завершення спостережуваних writes. Ці бар'єри не
перезапускають сценарій і не виправляють runtime стан. Історія охоплює
доставлені listener callbacks, не всі можливі внутрішні interleavings
браузера. Таймаути попередніх сценаріїв і retries незмінні.

Підтверджені межі: два normal windows на Linux, без session restore,
OS suspend/resume, browser-to-other-app focus, minimized windows, live
midnight або idle worker unload. Firefox macOS/Android та native Edge
цим не перевірені.

```bash
node runner.mjs --headed --filter=44 --max-failures=1
```


## Release metadata 5.3.21

На `1915faedaba52905e75c67607b446e3f3e395899`
[run 37994018974](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/37994018974)
підтвердив **43 passed, 0 failed/blocked/not-run**, усі 43 bodies started,
включно з native двома вікнами (44). Це доказ для 5.3.20 на цьому SHA.

Firefox-патч 5.3.21 узгоджує manifest version, package, source badge,
changelog та поточну E2E ціль. `target-version.mjs` читає manifest, тому
після застосування його default дорівнює 5.3.21. Історичні результати вище
не перейменовуються на нову версію. Chromium NONE-focus виправлення не
переноситься: відповідне Firefox native падіння не спостерігалося.
Нативний набір залишається 43 tests; повний результат 5.3.21 потребує нового CI.


## Native undo-close tab (45), release 5.3.22

Поточна закомічена база `09cb7d36a366f162e1ee931613cf597846a6c72e`,
[run 37998917091](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/37998917091),
має **43 native passed** на 5.3.21. Цей доказ не переноситься на 5.3.22.

Новий Linux/X11 сценарій використовує XTEST через `xdotool`: справжні
Ctrl+W та Ctrl+Shift+T. Перед вводом desktop title має містити унікальний
nonce вибраного fixture document, а active window перевіряється повторно.
Відновлення не викликає tabs.create, sessions API або corrective intent.
Єдина runtime reconciliation — початкова підготовка fixture.

Перевірки: новий native tab ID та document timeOrigin, один observed created
event; spent budget не зникає в жодному observed storage write; вкладка
не витрачає budget, поки закрита; foreground відновлюється; сумарний usage
не перевищує одну native elapsed timeline. Deadline відповідає збереженому
budget, реально завершує його, встановлює DNR і закриває restored tab.
Options/Popup reader показують точний остаточний usage; exhausted навігація
блокується, друге правило залишається allowed, revisions/Focus не змінюються.
Popup тут — reader tab, не додаткова toolbar-перевірка.

Це undo-close у тому самому browser process, **не startup session restore**,
OS sleep, mobile чи macOS/Windows. `nativeTabShortcutBackend` перевіряє
Linux DISPLAY, xdotool та XTEST до launch/body; backend failure — setup
blocker. Native API delivery/час/foreground не підміняються. Keyboard
delivery виконується один раз без retries. Unit protocol models перевіряють
відмову на чужому desktop title, зміні active window та недоступному backend;
вони не є доказом native browser restore.

CI встановлює xdotool поряд з Openbox/x11-utils. Native список після патча
має 44 tests; повний 5.3.22 CI залишається потрібним.

```bash
node runner.mjs --headed --filter=45 --max-failures=1
```


## Unchanged license verification during Daily Limit cleanup, release 5.3.23

`handleProStatusUpdate` no longer invalidates an in-flight blocking decision
when verification confirms the same `isPro`. Actual Pro transitions retain
early cancellation; other credential changes retain storage-event invalidation.
Firefox may deliver an equal-value `storage.sync` event, but correctness must
not depend on its presence or timing.

Nine production-worker/API-model regressions cover Pro, Free and Legacy with
no replacement event, a repeated credentials event before cleanup completes,
and that event after the DNR drain finishes. The API query executes before its
Promise completion is held. The tests verify successful license verification,
identical credentials, exact usage 60, DNR [21], and closure of only the exhausted
tab. The late branch captures closure before event delivery as well as after it.
Six absence/late cases fail on the original runtime; all nine pass with the fix.
These are module regressions, not a proof that native Firefox delivered the
failing ordering.

A separate headed Firefox 158.0/Linux audit on base
`280529d3c9933ed10b1fd771f1ebee782c214a74` observed a repeated equal-value
credentials event and successful native cleanup for Pro, Free and Legacy.
It used genuine data consent, a native Daily Limit deadline, DNR, tabs and a
loopback verifyKey response; only `tabs.query` completion delivery was held.
That audit explains why Firefox can pass the current ordering despite the
shared module weakness. It does not prove minimum desktop, Android, macOS,
OS sleep/resume, automatic event-page unload or every event ordering.

The existing 44 native scenarios, assertions, deadlines and fixtures are
unchanged. The complete native 5.3.23 CI result must be checked for its own SHA.

On the prepared 5.3.23 runtime, a separate headed Firefox 158.0/Linux invocation
passed all three targeted unchanged-verification cases (Pro, Free, Legacy).
Each delivered a genuine Daily Limit alarm, installed DNR [21], held a completed
native tabs query, executed one successful verifyKey request with native
consent, observed one equal-value credentials event, closed the exhausted tab
and retained a safe tab. This is three focused native probes, not execution of
the complete 44-scenario suite or native proof of absent/late event delivery.
The prepared source passed `npm run check`: 1759/1759 tests, no skips or failures,
and extension validation at 5.3.23. The patch still requires its own complete
native CI run after commit.


## Native nested frames (46), test-only addition at 5.3.23

A genuine HTTP parent embeds a Basic-blocked cross-origin document, which in
turn embeds a Daily Limit document. Native `scripting.executeScript` results
prove three distinct frame IDs, main frame 0, actual document URLs, DOM parent
relationships and parent referrer origins. Child result order and specific
child IDs are browser-dependent. Default referrer policy is retained; full
cross-origin referrer paths are not required.

A real child navigation preserves its frame ID and the parent's document.
Initial load, child navigation and a parent reload preserve usage 40 in every
observed usage write and the final snapshot, without a foreground deadline.
The identical Daily Limit URL then becomes top-level: real foreground time is
charged, its native deadline alarm is observed, DNR installs the exhausted rule
and cleanup removes the top-level tab. No corrective intent, synthetic event,
Date shim, alarm override or API hold is used after initial fixture reconciliation.
With Basic and exhausted Daily Limit DNR active, all three embedded HTTP
documents still load, while the two top-level navigations reach blocked.html
with exact reasons. The parent survives, usage and revisions are retained,
and Options/Popup readers show the exhausted budget. Popup is a reader tab.

This checks DNR main/sub-frame behavior and tab accounting, not
`webRequest.type`, `webRequest.parentFrameId`, worker idle, OS sleep, startup
session restore, minimum versions, mobile, macOS or native Edge. Production
modules, permissions, version, existing assertions, deadlines and retries are
unchanged. This new deadline phase starts with 20 seconds remaining and has
its own 35-second observation bound, as in the existing native window coverage.
The only additional HTTP responses are local synthetic documents.

Current native list: **45 scenarios**; listing is not execution.

```bash
cd e2e
node runner.mjs --headed --filter=46 --max-failures=1
```

The Firefox job budget is 25 minutes, including browser/package setup and all
45 scenarios. Base run 38042123433 on c92168ec1b494b37d79669b2c408641cc5823bb0
was cancelled after about 20 minutes, with 43 PASS lines and no FAILED line;
the workflow had a 20-minute job limit. Its log does not identify the exact
cancellation reason, and it is not a complete 44-scenario result. Increasing
only the aggregate CI budget lets the enlarged suite finish within its own
unchanged scenario bounds; it does not turn that cancelled run green.

## Pro feedback geometry (scenario 47)

The native Options scenario opens Pro, switches the fixture through Pro and Free and broadcasts the status from the actual background context. It then rejects one native verification request through the existing isolated HTTP fixture and checks message geometry in 340 px and 640 px Pro columns. A MutationObserver and every rendered animation frame retain the full observed history; a later successful layout cannot erase an earlier clipped message. Rules, usage, credentials, retry input and collapsed/inert state are also checked. Firefox grants its real authentication-info consent first. Column resizing is a desktop layout check, not Firefox Android or a mobile platform run.


## Browser lifetime accounting 5.3.26 (2026-10-13)

Base: `38383860f95f76dd8197287356abc4f38abf80ce`. The runtime now retains
spent Daily Limit budgets but discards a foreground segment belonging to the
previous browser lifetime. A storage.session marker is checked before elapsed
accounting, including a tab event preceding onStartup; ordinary background
replacement keeps the marker and the live segment. Boundary writes retain v1
counters and the durable remap journal. Firefox 113/114 without storage.session
uses an explicit queued onStartup boundary.

Migration ignores dictionary field order, preventing unchanged rules from
receiving new revisions merely because native storage reordered their fields.
No minimum version, permissions, telemetry or existing native assertions,
timeouts and retry policy change. Root checks passed 1810/1810; the previous
Chromium CI plus failing old-code controls identify the shared defects. The
Firefox native suite still requires the owner's CI, and native Firefox startup
session restoration has not been added or accepted in this iteration.

## A11Y-02 / 5.4.1: сценарій 48

`npm test -- --filter=48` перевіряє нативні Enter/Space/Tab/Shift+Tab у семи секціях,
виключення hidden-панелей із Tab, збереження чернетки після згортання,
accessible names списків і фокус кнопки прокручування. Сценарій не змінює
збережені правила. Для Chromium тут перевірено Blink-рендеринг; native
запуск блокується до тіла тесту через ProcessSingleton socket. Firefox 153
із тимчасовим встановленням пройшов до підвищення релізної версії (5.4.0 + A11Y-02).
Native E2E для фінальних метаданих 5.4.1 ще має пройти CI. Подробиці — `docs/accessibility-roadmap.md`.

## Парольний діалог / 5.4.2: сценарій 49

`npm test -- --filter=49` перевіряє встановлене розширення: native dialog/AX names,
Enter з другого поля, Tab/Shift+Tab, Escape, невірний пароль, cancel,
відновлення й дозволене видалення після правильної перевірки.
Локально Firefox 153: 49 і наявний 22 пройшли; native Chromium очікує CI.
Див. `docs/accessibility-roadmap.md`. `update.js` для 5.4.2 не змінено.


## A11Y-03 / 5.4.3: Feedback, Rule Packs and Schedule

Scenarios 50–51 cover named dialogs, real Tab/Shift+Tab, Escape, background
inertness, nested and standalone Schedule focus, validation, group editing,
one explicit Rule Pack save and Feedback dismissal. Node tests separately
cover controlled storage/tab failures, duplicate submissions and stale results.
Patch releases leave `update/update.js` unchanged.


## A11Y-04 / 5.4.4: keyboard rule state and chart day (52)

Scenario 52 checks native Space/Enter rule toggles, saved pressed state and
replacement focus; protected disabling still requires the real password gate,
including Escape cancellation. It checks chart radio names/roles, trusted
activation, exact daily text, one Tab stop, wrapping arrows, Home/End and visual
RTL direction. Local Firefox 153 temporary-install run passed; baseline 5.4.3
fails at its mouse-only SPAN. New full headed CI remains required.
See `docs/accessibility-roadmap.md` for evidence and platform limits.


## A11Y-04 / 5.4.5: native 200% browser zoom (53)

Scenario 53 resizes the isolated native browser window and calls the real
`tabs.setZoom(tabId, 2)`. It checks `tabs.getZoom`, CSS viewport and doubled DPR;
CSS zoom and Playwright viewport emulation do not stand in for browser zoom.
It checks compact editor action labels, a retained Daily Limit draft, Schedule
geometry/group focus/Escape, one explicit saved rule, and Rule Packs/password
modal geometry. It restores zoom and window size in `finally`. Chromium uses
`@native-visibility` for its existing native viewport fixture; Firefox headed
runs start a window manager. The registered totals are 51 Chromium and 52 Firefox.

Local Firefox 153 temporary-install run passed. On baseline 5.4.4 the same
scenario fails because the Options body exceeds the real zoomed viewport.
Focused loopback DOM/CSS checks cover en/uk/de/ar at 320px, de/ar at 360px and
en at 1280px in Blink 151 and Firefox 153. Saved-rule table widths and address
wrapping remain unchanged by request. New full native CI, actual screen reader,
Android/macOS and minimum-version checks remain required. Baseline 5.4.4 Firefox
CI passed 51/51; the Chromium run was cancelled after 20 passes.
See `docs/accessibility-roadmap.md` for exact scope, sources and limitations.


## A11Y-04 / 5.4.6: Popup keyboard state and focus (54)

Scenario 54 checks computed names for Popup URL fields and native rule buttons,
trusted Space/Enter, saved pressed state, focus after deferred replacements,
password cancellation/authorization, real Focus start/stop availability, and
background refresh/removal focus. It reads actual storage and uses production
handlers; the final background changes seed isolated test data. Node regressions
separately control pending authorization, duplicate activation and read races.
The registered totals are 52 Chromium and 53 Firefox scenarios.

Firefox 153 temporary-install scenario 54 passes; baseline 5.4.5 fails at the
old SPAN. Loopback Blink/Firefox rendering is separate from installed Chrome
and actual screen-reader speech. See `docs/accessibility-roadmap.md`.

Base 5.4.5 CI: Chromium 51/51; Firefox 50/52 (27 and 49 failed). Firefox 27 now
waits for the previous Save/visibility refresh before Add using the existing
DOM-settle guard. There is still no settle between Add and the early field
transition, and the native former-100ms callback gate remains in place.
Scenario 49 waits for the exact computed AX names after the trusted key event;
no user action is replayed and no deadline is increased. New scenario 54 also
reacquires a stale WebDriver name read while real refreshes replace its row.
Local Firefox 153 scenarios 27/49 pass. Exact CI Firefox 158.0b2 cannot launch
locally (SIGBUS before --version), so a new full headed CI remains necessary.

## A11Y-04 / 5.4.7: Popup notification lifecycle (55)

Scenario 55 checks a pre-existing empty polite/atomic status, two trusted Enter
activations of the real invalid-Focus-duration path and an ordered pending
message from the production mutation formatter. It verifies repeated text with
an empty update between notices, computed status role, unchanged focus, no Focus
start, native Tab reachability, the production Feedback prompt controller with
real eligible storage, Escape/resume and a clean status after navigation.
The pending message is a formatter probe, not a simulated committed mutation.
The manual Feedback email button is not used to open the prompt.

Registered totals: **53 Chromium / 54 Firefox**. Local temporary-install native
Firefox 153 passes; baseline 5.4.6 fails because the persistent status is absent.
This is a Popup tab, not the toolbar window. Blink 151 / Firefox 153 loopback
checks cover 16 narrow/RTL/large-text/preference states and actual keyboard
scrolling; they do not replace installed Chromium or screen-reader speech.
`npm run check`: Chromium 1969/1969, Firefox 1948/1948; validation and 70 contrast
pairs pass. No suite deadline or retry policy changes.

Base 5.4.6 native CI is green: [Chromium 52/52](https://github.com/MarkAlexI/blockSiteExtension/actions/runs/39930252787)
and [Firefox 53/53](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/39929856345).
The new 5.4.7 full headed CI still needs to run after applying the patch.

## A11Y-04 / 5.4.8: Settings field validation and save feedback (56)

Scenario 56 uses real Options controls and trusted Enter, real rule validation
and commits, per-field descriptions, retained drafts, Daily Limit rejection,
duplicate Save guards and Add/Edit/Search focus outcomes. Native alert must not
open. A forwarding RPC gate controls timing before dispatch; one successful add
reply gets a controlled pending flag to exercise the UI state. This is not a
native DNR failure simulation, and no mutation is retried.

The error messages share the existing five columns below the editor and provide
localized links to each invalid field. Six loopback layouts per engine cover
narrow screens, RTL, large base text and forced-colors; all twelve saved-column
comparisons match the baseline. The 36 error states have no axe WCAG A/AA
violations, with some color-contrast results incomplete. Node results:
Chromium 1985/1985, Firefox 1964/1964, validation and 70 contrast pairs.
Registered totals: **54 Chromium / 55 Firefox**. Native Firefox 153 scenario 56
passes; baseline 5.4.7 fails at the missing persistent Options status.

Base 5.4.7 CI: [Firefox 54/54](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/39938638076)
and [Chromium 52/53](https://github.com/MarkAlexI/blockSiteExtension/actions/runs/39938463923).
Scenario 55 passes in both. Chromium startup restore fails in setup while
waiting for install Options. The artifact confirms enabled persistent unpacked
5.4.7 and a live worker/process, with no Options target observed. The missing
page's cause is not established by these artifacts; its assertion is retained.


## A11Y-04 / 5.4.11: keyboard-accessible rule deletion (59)

Scenario 59 exercises Options and Popup with trusted keyboard input. The Strict
Mode countdown uses the real ten seconds, requires a second activation and
supports Escape and native Cancel. A focused confirmation survives the normal
five-second inactivity window. The test verifies a computed site-specific name,
a quiet timer, pending duplicate guards, real assignment/whitelist commits,
explicit retry and neighboring/empty-list focus. Native Tab continues from a
later user focus choice. A forwarding RPC gate controls dispatch timing; one
failed reply is deliberately modeled for the UI retry, not a real worker error.

Local Firefox 153 temporary installation passes scenario 59. Loopback Blink 151
and Firefox 153 cover 48 configurations / 144 idle, waiting and ready states:
Popup and Options in both variants, narrow screens, RTL, enlarged base text and
forced-colors. Saved-column widths match idle. Axe reports no A/AA violations;
color-contrast and label-content-name-mismatch have incomplete results. These
checks distinguish native Firefox tab behavior from API-model layout tests.


## Statistics refresh і keyboard focus, 5.4.12

Спільний scenario 60 у `statistics-scenarios.mjs` перевіряє named range group,
нативні Tab/Arrow/Home, незалежні вибрані дати, storage refresh сфокусованого
radio, later Search choice, 7/30-day fallback, overlapping reads і safe retry.
Gate затримує доставлення справжнього snapshot; окрема method error є UI fixture,
а не відтворенням нативної API-відмови. Firefox 153 Linux headless temporary
installation проходить цей focused scenario з 1 body started, 0 failed/blocked.
Цей результат не є повним suite або доказом Chromium/Edge/Android/macOS.

## Backup import і keyboard focus, 5.4.13

Спільний scenario 61 у `import-scenarios.mjs` перевіряє persistent localized
status, реальний File read із затриманою delivery, duplicate keyboard activation,
ignored second selection і один worker replacement. Пізніший Search choice
скасовує ще не підтверджений import. Explicit retry проходить справжній password
dialog і native confirm; gate утримує відповідь після реального worker commit,
щоб перевірити збереження Search focus/draft і результат після toast expiry.
Generation є opaque token; кількість intents спостерігається окремо.

Local Firefox 153.0 / geckodriver 0.37.0 / Linux headless temporary installation:
61 і наявний reader scenario 18 passed. File-input upload не є автоматизацією
OS chooser cancellation. Pending sync і failure interleavings перевірені Node
API-model tests. Native Chromium/Edge, screen-reader speech, Android і minimum
browser acceptance не випливають із цих результатів. Поточна реєстрація:
59 Chromium tests / 60 Firefox scenarios; listing не означає execution.

## Clear All / Reset Settings, 5.4.14

Спільні scenarios 62/63 у `bulk-settings-scenarios.mjs` перевіряють shared
Import/Clear/Reset guard, native keyboard/password/confirm і persistent results.
62 затримує пароль у першому Options, імпортує нові rules в іншому та перевіряє
worker stale-generation rejection. Fresh Clear з delayed real reply зберігає
пізніший Search focus/draft; repeated/conflicting Enter не додає mutations.
63 затримує acknowledgement реального reset write, перевіряє exact defaults,
пізніший notification field choice через Space двічі та Search draft/disclosure,
окремо рахує reset і наступні setting saves, перевіряє document identity після
попереднього reload deadline. Delivery gates не замінюють native write results.

Firefox 153.0 / geckodriver 0.37.0 / Linux headless temporary installation:
49/61/62/63 passed у фінальних focused invocations. Native Chromium/Edge локально
обмежений AF_UNIX EPERM; screen-reader speech, OS chooser cancellation,
cloud-sync completion, native API failures, Android і minimum browser acceptance
не випливають із цих результатів. Поточна реєстрація: 61 Chromium tests /
62 Firefox scenarios; listing не є execution. Таймаути та retries не збільшено.


### Pomodoro 5.7.0: cycle protection and controls

Hardcore protects the entire Pomodoro, including breaks, and requires automatic
continuation. The saved end time survives recovery; explicitly skipping a break
can shorten it. Overdue recovery never invents work intervals. A partial recovery
interval clipped by the end time is not counted as a completed work session.

Cases 97–100 exercise responsive fields at 320/360/768 CSS pixels, 200% text,
RTL labels, visible active buttons, modal cancellation/keyboard focus, protected
breaks and popup reopening, fixed-deadline recovery, and confirmation racing an
automatic work transition. Small iframe viewports exercise real layout without
claiming Android API coverage. Transition tests alter saved fixture deadlines;
production alarms and clock APIs remain native.

Firefox case 95 requires persistent installation. A temporary unsigned add-on
cannot establish preservation across a full browser restart. Keep that result
separate from popup reopening, native alarm recovery and API-model startup tests.

### Firefox discarded neighbour: native close selection (131)

Case 131 installs a temporary peer extension with only `tabs` permission and
uses its real `browser.tabs.discard()` call. It exercises the production blocked
page Close button and Whitelist Focus automatic closing, each with a discarded
allowed right neighbour and a non-discarded control. Native tab IDs, selection,
discard state, URL and document identity must agree; the test never activates or
reloads the expected successor to repair the result. Owner/MRU-on-close selection
preferences are disabled explicitly in the disposable profile.

Run `node e2e/runner.mjs --filter=131 --max-failures=1` with the usual
`BD_FIREFOX_BINARY`, `BD_GECKODRIVER`, `BD_INSTALLATION=temporary` and result
paths. `discard-neighbour.json` records all four cases. The helper XPI is created
under the system temporary directory and removed with the harness; it is not a
runtime extension asset.

Focused native runs passed on Linux headless Firefox 161.0.1 and 162.0b5. These
results do not establish manual-Unload behaviour, Android support, macOS window
focus or Nova popup-panel corner geometry. Native panel geometry still requires
a working graphical session and normal/compact density checks.

Case 131 uses one existing 15-second observation deadline for native tab state,
the published BiDi context URL and the restored document. In pinned Firefox
158.0b2, `tabs.status === 'complete'` can precede the restored context URL; it is
not a document-readiness barrier. Pending observations are retained alongside
the final tab/context/document evidence. The wait performs reads only, has no
scenario restart or fallback activation, and propagates protocol errors.


## Scripting result data contract (132)

Scenario 132 imports the production `readAndObserveDailyLimitVisibility` and
passes that exact function to the real `scripting.executeScript` API. Its raw
result is inspected inside the extension context before BiDi/Playwright JSON
transport can normalize a class, accessor or unsupported value. The exact
`{ visibilityState, hidden, hasFocus }` plain data shape must survive both JSON
and structured clone unchanged. Top frame, native DOM controls and a real
visible → hidden → visible tab sequence are required; no args are passed by
the production probe. Native DNR blocking, its HTTP positive control and exact
inactive 123417/43991ms budgets remain required.

Node guards reject rich/undefined/function/accessor/Proxy/cyclic data before
serialization; production-tracker tests compare both modeled transports,
including nullable hasFocus and exact foreground accounting with remainders.
The helpers do not change extension runtime, CSP, permissions or accounting.
This is warm desktop API acceptance, not physical Android visibility, OS sleep,
Safari/WebKit acceptance or a change to browser serialization defaults.

## First toolbar Popup during installation (133)

Scenario 133 uses a fresh Firefox profile and opens the native toolbar Popup
before the install Options tab appears. An owned copy of the AMO runtime holds
delivery of the first successful native rules-initialization read. X11 input
performs one trusted Add and Save while the read is held. The native event page
must receive the save before release and send one successful response after it.

After the normal install boundary, the test reads exactly one saved rule and
its native DNR rule. The target reaches loopback HTTP before install and must
be redirected before HTTP on its first post-install navigation. An unrelated
URL still reaches HTTP. The clean profile supplies all install state, and the
probe lives in the disposable XPI.

Run `xvfb-run -a node runner.mjs --headed --filter=133` on Linux with the
desktop dependencies used in CI. The test runs in core and Firefox 128
compatibility. Use an instrumented development XPI, with temporary installation
on release channels via `BD_INSTALLATION=temporary`. The test measures this
install-time overlap on desktop.

## Manual Focus expiry while Firefox is closed (135)

Scenario 135 starts a real one-minute Hardcore Focus through the Popup reader,
proves native DNR blocking and quits the owned Firefox process normally. It
checks OS process absence, waits until the original deadline passes and
relaunches the same persistent profile. Before any extension reader, passive
browser-parent storage, session, alarm and DNR observations require exactly one
saved completion and unchanged inactive budgets (123417/43991 ms). Native tab
inspection rejects an extension reader opened before that observation.

The Focus-only origin must receive HTTP again while Basic protection stays
blocked before the origin. A second normal process replacement and both
readers must retain the single completion, cleared Hardcore state, exact
budgets and complete alarm inventory. Both closed intervals are at least eight
seconds; the first includes the original deadline with a one-second margin.
No clocks, stored deadlines or alarms are rewritten to force completion.

Firefox alarms do not persist across browser sessions: recovery is accepted
from the saved state and statistic. The reused passive completion observer is
installed at the pre-reader boundary and rejects later replay; it does not
claim complete activity history before Marionette attaches. In contrast,
scenario 134 still requires its one genuine future native completion alarm.
This is event-page restoration, separately from Chromium service-worker
ActivityLog, suspended-process tests, crash and physical device sleep.

135 belongs to Linux lifecycle and the strict minimum-128 compatibility gate
(now 30 bodies). macOS smoke and historical ESR 115 inventory are unchanged.

```sh
node runner.mjs --filter=135
xvfb-run -a node runner.mjs --headed --filter=135
```

Sources: [Firefox alarms](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/alarms)
and [runtime.onStartup](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/runtime/onStartup).

## FQDN ports and native URL serialization (136)

Scenario 136 compares the packaged production compiler and JS matcher with
actual native DNR navigation for nine filters and forty-four declared cases:
domain-label boundaries, DNS trailing dots, literal paths, `%2F`, `%252F`,
encoded question/hash paths, an encoded query-value partial filter and
protected-domain DNR exclusions. Every case first reaches real HTTP with no
Basic rule. Armed rows require nineteen blocks before HTTP and twenty-five fresh
HTTP/DOM identities. Nine removal controls must reach HTTP again; exact
inactive 123417/43991 ms budgets remain.

Encoded question and hash data stay in the path. The literal query and
fragment controls keep their different structure; fragment text is excluded
from the HTTP receipt but retained in the browser URL. The query-value phase
uses the established partial-filter syntax (not a normal URL rule, whose
query is discarded). Bare query separators, double escapes, and a different
parameter position are independent negative controls. The marker is added
without re-encoding other query data. HTTP URL and Chromium raw request-target
receipts must retain the escapes; native readback and budget guards remain.

Firefox uses its existing loopback HTTP proxy, including the reserved fixture
namespace's trailing-dot spelling. Chromium uses a real loopback HTTP server
and scoped DNS mappings, without route fulfillment for the test documents.
The literal current filter contract is retained: domain-only rules cover the
dot alias; path rules keep the dot and non-default port in the URL filter.
No path is decoded before compilation or matching.

The protected-exclusions phase arms the ordinary fragment `markdigital`.
It requires the installed native rule to retain both `markdigital.cc` and
`markdigital.cc.` in `excludedRequestDomains`. The exact protected authorities
and child subdomain (both spellings) must reach HTTP; three suffix impostors
must block before HTTP, and a prefixed label and path-only lookalike remain
allowed. The protected test path, unique scenario token and loopback port
scope fixture access; no request is forwarded to the real protected host.
The offline proxy denies these authorities before and after the scenario,
and never permits HTTPS CONNECT to them.

Relevant native-engine discussion: [Bugzilla 2107531](https://bugzilla.mozilla.org/show_bug.cgi?id=2107531).

This caught a production classifier defect: a bare `host.:port/path` looked
like an unsupported scheme, so DNR synchronization excluded it before the
compiler. The classifier now accepts one optional final hostname dot before
the port. Unsupported schemes, protected domains and double-final-dot inputs
retain their existing guards. Saved rules and filter semantics are preserved.

```sh
node runner.mjs --filter=136
BD_E2E_GROUP=compatibility xvfb-run -a node runner.mjs --headed --filter=136
```

136 runs in core and minimum-128 compatibility (31 required bodies). Keep
native browser results separate from the model oracle and HTTP fixture tests.


### Native Popup reopening (151)

Scenario 151 opens twenty genuine browser-action panels, sends sixteen native Escape inputs and uses the production Options link four times. Each toggle uses XTEST pointer input, preserves one saved assignment and its replacement generation, changes that rule's persisted revision, and checks actual dynamic DNR. It also performs one allowed and one blocked fixture navigation. Five different Options documents must replace their closed predecessors. The evidence oracle rejects missing cycles, reused documents, synthetic inputs, stale revisions, duplicate rules and incorrect blocking.

This test uses the existing Linux/X11 desktop backends and the current per-scenario deadlines; it adds no retries or product changes. It is required in Linux core. The 24-scenario macOS smoke inventory stays unchanged.
