# DNR readiness during browser startup

Scenario 66 requires an actual block on the first sampled navigation of a
cold Firefox process.

## What is measured

Production rules target `main_frame`. The probe records an allowed HTTP control,
then navigates that same top-level document to a ruled host. It never fetches
the ruled URL as a substitute for navigation and never tests a subframe rule.
Before setup, that exact target host must reach the real loopback fixture. After
seeding a production `always` rule, a warm navigation must redirect to the real
packaged `blocked.html` with the expected host and `reason=always`.

The same profile is then restarted persistently, with a new browser PID. Before
opening extension UI or reading the extension state, an ordinary HTTP page
navigates to the blocked host. The test verifies the matching blocked document
for attempt one and zero target HTTP receipts. The allowed control must reach
the server in the same run.
The fixture is token-scoped, uncached and limited to 1000 attempts. The existing
15-second functional observation deadline is unchanged; there is no speed budget.

An HTTP hit ends strict observation. The report retains every receipt seen
before extension UI opens. After observation, the same profile marker, saved
rule and native DNR rule must be present. A separate warm control on failure can
confirm that the rule became effective later.

| Target | Start and observation scope |
| --- | --- |
| Chromium scenario 66, CI `lifecycle` | Native full-process exit/relaunch, same installed profile, 12 restored CPU-pressure tabs plus one active unruled driver. Driver runs during native restore before CDP attachment. An independent observer starts after CDP attachment, before tracing/routes or waiting for CPU pressure. Popup measurement does not wait for DNR readiness. |
| Firefox Desktop scenario 66, CI `core` and headed Firefox 128 `compatibility` | WebDriver starts the first controlled navigation after attaching, before opening extension UI. |
| Firefox Desktop scenario 66 with `BD_DNR_SESSION_RESTORE=1` | Only the ordinary HTTP control tab remains open at shutdown. Firefox restores it on startup and its page script issues the navigation independently of WebDriver. The test records whether the attempt started before WebDriver attached. |

New navigation events may naturally start the background context. The test does
not claim the background remained asleep, nor identify which initialization phase
was running when DNR first applied. Firefox's existing enabled static bootstrap
ruleset is preserved. Firefox Android, Edge and Safari are outside these runs;
desktop Firefox 128 has its own compatibility acceptance lane.

## JSON evidence and interpretation

Chromium keeps attachment `cold-startup-popup-measurement`, schema version 2,
adding independent `dnr` evidence alongside the existing first-response/Popup/input measurements.
Its `dnrPartial` is retained on failure. Firefox writes
`test-results/66/cold-startup-dnr-measurement.json`, schema version 3.
`preUi` contains the receipts captured at the initial observation, including
failure. `partial` also captures fixture activity during the later controls.
Compare the recorded mode and observation boundary before comparing timings.
Both record browser/version, process identity and OS/CPU/Node/memory identity.

| DNR field | Interpretation |
| --- | --- |
| `observationFloorAt - launchedAt` | Observer attachment/setup delay. |
| `firstProbeStartedMs` | First positive-control receipt after launch, before navigation dispatch; the browser still awaits the loopback acknowledgement. |
| `firstBlockedAttemptStartedMs` | Receipt for the final attempted navigation that produced the observed redirect. |
| `firstBlockedObservedMs` | Upper bound from launch to confirmed native blocking. Includes observer/setup and polling overhead. |
| `firstAttemptBlocked` | Whether the first sampled navigation was blocked. |
| `earlyAllowedRequests` / `allowedRequests` | Count and receipts of attempts that actually reached HTTP before the first block. |
| `preUi.allowedRequests` (Firefox) | Target HTTP receipts before opening extension UI. A nonempty array fails the strict observation. |
| `firstProbeBeforeDriverAttachment` (Firefox) | Whether the first positive-control receipt arrived before the WebDriver session was ready. |
| `observedBeforePopup` (Chromium) | Whether native blocking was confirmed before the Popup command; confirmation is not a gate for that command. |

The test requires `firstAttemptBlocked=true` and `earlyAllowedRequests=0`.
The result covers the sampled navigation. The session-restore mode is opt-in
because Firefox 128.0 ESR allowed requests during native restoration in the
local regression runs. The default CI probe covers the post-attachment window.
Compare the DNR upper bound with `launchToFirstReplyMs` and
`launchToPopupReadyMs` only within the same Chromium run and comparable machines.
Firefox does not claim a true native Popup timing from its packaged probe tab.
The existing CPU receipts prove pressure during the Popup interval only. DNR is
observed without waiting for that workload gate, so its sample does not claim the
same CPU pressure.
Schema version 2 adds a thirteenth restored driver tab and an observer. Establish
a new native baseline; do not treat schema-1 and schema-2 timings as identical setups.

## Local execution

From the corresponding repository root, install its pinned E2E dependencies with
`npm --prefix e2e ci`. Native binaries/X11 tools are installed by the existing CI.
Build and unpack the current store package following the main E2E README.

Chromium, inside `e2e`:

```bash
xvfb-run -a node node_modules/playwright/cli.js test startup-responsiveness.spec.mjs
```

Firefox Desktop, inside `e2e` (persistent Developer Edition/Nightly or signed XPI):

```bash
xvfb-run -a node runner.mjs --headed --filter=66
```

Use the same runner for the strict session-restore check.

```bash
BD_DNR_SESSION_RESTORE=1 xvfb-run -a node runner.mjs --headed --filter=66
```

`node --test tests/dnrReadiness.test.js tests/dnrReadinessObserver.test.js`
exercises the actual HTTP fixture, serialized navigation producer and
acceptance/negative controls, including fallback-only enforcement. It is not a
native benchmark. Check the delivery checkpoint for checks actually completed;
listing, syntax and Node tests cannot supply a missing browser measurement.

## Evidence motivating this measurement

- [Chrome DNR contract](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest): dynamic rules survive browser sessions, so UI readiness does not define enforcement readiness.
- [Mozilla bug 1821676](https://bugzilla.mozilla.org/show_bug.cgi?id=1821676): as checked October 28, 2026, still NEW; documents the separate issue of startup traffic preceding DNR loading.
- [Mozilla bug 1921353](https://bugzilla.mozilla.org/show_bug.cgi?id=1921353): historical restart/cache defect fixed in Firefox 133 and ESR branches; its old symptoms are not evidence of a current extension defect.
