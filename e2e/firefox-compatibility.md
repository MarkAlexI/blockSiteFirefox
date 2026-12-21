Scenario 150 requires real backup-file selection, early oversized rejection,
malformed-file rollback, lock release and one same-filename successful retry with
native confirmation, Unicode profiles, both Options and real blocking. The
pinned Firefox 128 group now requires 45 executed bodies; a filtered local 150
pass is not full-group acceptance. Android file pickers remain untested.

Scenario 149 adds controlled storage-write rejection through the production password-recovery UI. Protection, rule preservation, localized error, restored Cancel/Escape and another Options' password gate remain mandatory. Fault injection does not establish a native quota error or Android Back behavior. The pinned group now requires 45 actual bodies.

Scenario 148 adds a real password recovery write, held before native commit and
after native completion but before acknowledgement delivery, with trusted Escape/Enter, independent Options,
a native alert/reload and new-password authorization. Both supported Firefox
versions must execute its body; no simulated write counts as acceptance.

# Firefox Desktop compatibility - 5.7.12, 2026-12-20

Scenarios 146/147 add close/focus and real toolbar-Popup cancellation acceptance
on the supported minimum, including its absent public CloseWatcher API. Desktop
Escape success does not establish Android system Back behavior.

Scenario 145 adds native C0/space edge padding, distinct internal/encoded controls,
canonical duplicate rejection and padding-only validation. The current 45-body
acceptance gate includes it without changing deadlines or the historical ESR 115 set.

The current Firefox 128 group selects 45 native bodies. Scenario 140 adds
numeric IPv4 target aliases, ten browser URL spellings, strict early blocking,
duplicate rejection, removal controls and exact inactive budgets. Full-group
acceptance still requires the original complete-result gate; a filtered local
140 run does not replace the other bodies or establish Android support.
Scenario 141 adds native IPv6 ::1 spellings with a required IPv6 socket receipt,
duplicate rules and exact budgets. Its filtered run also leaves full-group
acceptance to the complete-result gate.

Scenario 142 adds actual-host enforcement for URL userinfo, including deceptive
username text, repeated @ signs and canonical rule duplicates. Its filtered local
result does not replace the complete group acceptance gate.

Scenario 143 adds native raw and encoded backslash URL scope, canonical aliases
and exact budgets. Its filtered local result does not replace the complete
complete Firefox 128 acceptance gate.

Scenario 144 adds native URL control-character stripping, encoded control scope,
canonical aliases and exact budgets. Its filtered run does not replace the full
45-body Firefox 128 acceptance gate.

## Historical 5.7.6 baseline, 2026-11-30

The 5.7.6 manifest minimum is **128.0** on both Desktop and Android.
The shared minimum also avoids AMO's `permissions.request` Android warning,
whose API check reads the Desktop minimum instead of `gecko_android`.
ESR 115.31 is no longer supported by the current package.

The current compatibility job exercises Firefox 128.0 ESR on Linux. Historical
ESR 115.31 observations below apply only to the earlier compatible packages.
The 5.6.0 Android audit established a manifest-parser failure on 120 and loading
on 128; full Android 128 functional acceptance remains separate. The
Desktop group at that baseline selected 21 scenarios from `scenario-groups.mjs`; the 5.7.6
candidate requires its own CI run.

## Observed installation boundary

On Linux x64, stock Firefox 113.0 / geckodriver 0.33.0 rejects the actual signed
AMO 5.6.0 XPI and the unsigned runtime ZIP before any scenario can execute:

```text
Reading manifest: Error processing browser_specific_settings.gecko:
Unexpected property "data_collection_permissions"
```

This is an installation failure, not a failed Node test, unavailable browser,
or proof that the extension's JavaScript ran. Do not remove the field from the
test package and call the result acceptance of the production package.

Mozilla bug 1757293 changed unknown Gecko manifest properties from errors to
warnings in Firefox 128. Bug 1996829 later backported this to ESR 115.31.0.
A separate stock ESR 115.31.0 probe installs the signed 5.6.0 XPI, grants host
access through the native prompt and checks real blocking before and after a
browser restart. The historical `esr115` harness selects the seven baseline bodies
01, 05, 06, 07, 21, 25 and 46. ESR 115 cannot observe
`browsingContext.userPromptOpened`; that group subscribes to `log.entryAdded` and does not include scenarios that require the
unavailable event. Modern groups keep both subscriptions.

The compatibility decision for 5.6.1 keeps the tested ESR branch and raises
the Android minimum. Historical installation observations below still refer to
the actual signed 5.6.0 package, not a signed 5.6.1 release.

## Target and scope

- Current package: Firefox **128.0 ESR**, Linux x64, real headed browser under Xvfb. ESR **115.31.0** results are historical.
- geckodriver **0.35.0**, pinned Selenium and fflate from `e2e/package-lock.json`.
- Disposable native profile, persistent unsigned AMO runtime, the normal ESR
  developer preference for signature enforcement in that profile only.
- Normal certificate validation with the existing loopback HTTP/TLS fixture CA.
- The ordinary release 128.0 also passed native scenario 01 with the signed AMO
  5.6.0 XPI, independently of the ESR unsigned-package run.

| Existing ID | Acceptance |
| --- | --- |
| 01 | Two Options callers, rules, actual DNR redirects |
| 05 | Durable usage remap recovery after browser restart |
| 06 | Mixed v1 usage migration after restart |
| 07 | Actual foreground accounting and native limit alarm |
| 21 | Skip/Undo across views, stale A-B-A actions and restart |
| 25 | Original schedule alarm, one handled occurrence, Focus completion across restart |
| 46 | Native nested frames, parent accounting and real navigation blocking |
| 66 | Cold background readiness before extension UI opens |
| 112 | Two isolated redirect chains through a real background restart |
| 113 | A newer pending navigation invalidates held redirect authorization |
| 114 | A late final tab read cannot replace a newer pending navigation |
| 115 | Real background termination does not trigger a stale redirect fallback |
| 116 | Forty distinct native HTTP hops, safe completion and repeated-pair loop protection |
| 117 | Native cold message/navigation callbacks overlap held storage results in a temporary instrumented runtime |
| 118 | Completed web/blocked visits permit JS revisits; delayed native completion cannot erase a newer redirect chain |
| 119 | The same strict completion, revisit, fragment and exact-budget checks over native loopback TLS |
| 120 | Native warm 301/302 HTTP cache over loopback TLS; Basic and exhausted Daily Limits, passive BiDi cache proof, no protected HTML execution, exact counters/fragments/millisecond budgets |
| 121 | Raw native webRequest main/subframe and parent IDs compared with real three-level HTTP documents; top-level blocking, retained fragments/parent documents and exact budgets |
| 122 | Native request/webNavigation/tabs trace across document replacement and same-document history/hash; a real old-document beacon response arrives after a new Basic/Daily blocked page, exact budgets and counters |
| 123 | Static/dynamic/session XHR precedence in both enable/add orders, explicit priority and action controls, documented Firefox tie, exact budgets and production main-frame Basic/Daily after cleanup |
| 124 | Native main-frame block/redirect precedence, same-address XHR controls, correlated native aborts, causal removal of each winning block rule, new document/fragment proof and exact budgets in both install orders |

Scenario 117 adds a first-import probe only to an owned temporary copy of the
background module. Its manifest and production worker body remain identical;
actual storage success results are delayed without top-level await, synthetic
events or new permissions. Scenarios 118 and 119 use their own temporary first-import
callback-delivery probe, retaining the real native arguments and the complete
production body. Scenario 119 additionally trusts a disposable loopback CA only in
the owned profile, with native certificate validation enabled. Scenario 120 also
trusts only its own loopback CA and observes native BiDi network events without
interception or cache changes; it uses the ordinary packaged runtime. The other
scenarios use the ordinary packaged runtime, except121/122/123/124. Scenario121's disposable manifest
adds read-only `webRequest` solely for the native request journal. Its worker and
all other runtime files are byte-identical, and the product manifest is unchanged.
Scenario122 also adds read-only webNavigation in its disposable manifest. Its worker
and every other runtime file remain identical. Document IDs are required on
Firefox153+;128 independently proves document replacement with native frame0,
DOM tokens and performance.timeOrigin. No cross-API clock ordering is assumed.
Scenarios123 and124 each append one generated static ruleset only to their disposable package;
its permissions and worker are unchanged. The owned minute reconcile alarm is
paused for manual native API fixtures and restored before production main-frame
controls. This does not establish cold-start/lifecycle behavior.
Scenario124 uses native link actions, passive BiDi fetchError correlated by context
and URL, plus removal/restoration of the selected fixture source to establish the
cause of each native abort. A generic NS_ERROR_ABORT alone cannot satisfy its gate.
Scenario 46 continues to exercise the ordinary package. Scenario 121 covers HTTP
origins on separate loopback ports; other cross-site/OOPIF and worker requests
are separate cases.

These bodies are reused without changed deadlines, synthetic alarm dispatch,
fake clocks, forced JS clicks or test retries. Scenario 25 has sound disabled
by its existing fixture; it is not an audible-completion acceptance test.
Scenario 46 requires headed mode and normal native desktop focus handling.

## Test harness differences

`BD_GECKODRIVER_LEGACY=1` omits the newer `--allow-system-access` flag, which
geckodriver 0.35 does not accept. Default modern-browser runs retain the flag.
In a native probe, geckodriver 0.37.1 / Firefox 128 rejected the add-on install
command; the pinned 0.35 pair executes it. A documented version range alone
does not establish compatibility of every driver command.

Only the compatibility groups supply the live probe as BiDi
`browsingContext.create.referenceContext`. Without this explicit target, the
native Firefox 128 run failed after Focus cleanup (`tabBrowser is undefined`). The
reference is reset when a new browser process launches. This chooses the owned
test window; it does not change the extension, repeat an action, move a deadline
or alter multi-window targeting in the modern suite.

For ESR 115, the fixture opens the real onboarding page, selects its owned tab,
clicks Activate Full Protection with WebDriver and accepts the browser's native
host-permission button with Space. A background tab can leave a native request
queued; selecting the sender tab resolves the exploratory probe's earlier stall.
Old XUL buttons dispatch a trusted `command` event for keyboard activation;
HTML buttons dispatch `click`. Both require `isTrusted=true` and keyboard detail 0.
The fixture never pre-grants access and fails if permission is missing after a
restart, rather than requesting it again. This flow is isolated to `esr115`.

The shared Add-rule helper selects the existing `tr.rule-editor-row` class.
Firefox 115 cannot parse the previous `:has(.save-btn)` test selector. This is
a selector for the same production editor row, without a runtime DOM change.

## Local run

Use Node 22+, OpenSSL and headed Linux dependencies from the workflow.
Set `BD_FIREFOX_BINARY` to the extracted 128.0 ESR binary and
`BD_GECKODRIVER` to the extracted 0.35.0 executable. From `e2e/`:

```bash
npm ci
BD_E2E_GROUP=compatibility BD_GECKODRIVER_LEGACY=1 xvfb-run -a npm run test:headed
node verify-compatibility-result.mjs
```

Historical ESR 115.31 reruns require an earlier checkout/package whose manifest
permits that browser. Point `BD_FIREFOX_BINARY` to that ESR binary, keep
geckodriver 0.35.0, and use `BD_E2E_GROUP=esr115` for both the run and verifier.

The workflow downloads pinned official archives, checks browser and driver SHA-256 hashes,
builds and unpacks the tracked AMO package, runs all 43 selected scenarios and
verifies `results.json`. The final `e2e` job requires the Firefox 128 compatibility job alongside all
existing Linux groups and both macOS architectures. A new GitHub run is still
required after committing the patch.

The verifier rejects wrong browser/driver/release, headless or temporary
installation, missing/duplicate IDs, unstarted bodies, failed cleanup and
unfinished or partially passing reports. Node tests include negative controls
for those cases.
The ESR 115 verifier also rejects absent/pre-granted access, synthetic activation,
incorrect observation metadata and permission loss hidden by another grant.

## Primary references

- https://bugzilla.mozilla.org/show_bug.cgi?id=1757293
- https://bugzilla.mozilla.org/show_bug.cgi?id=1996829
- https://firefox-source-docs.mozilla.org/testing/geckodriver/Support.html
- https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/
- https://extensionworkshop.com/documentation/develop/testing-persistent-and-restart-features/
- https://support.mozilla.org/en-US/kb/root-certificate-expiration


Scenario 151 additionally requires twenty genuine toolbar Popup cycles, native Escape and Options navigation, five fresh Options documents, and allowed/blocked navigation controls on Firefox 128. It is part of the strict minimum-128 inventory (46 scenario bodies). Historical ESR 115 and macOS smoke inventories are unchanged.
