# Native version-update preservation — scenario 67

## 5.8.0 release-notice boundary

The seven passive 5.7.12 upgrade cases explicitly seed
`settings.showNotifications = false` on the previous version and require that
opt-out to survive the update. They still require the exact singleton
`about:blank` tab inventory before the first matching HTTP request. Never
dismiss, filter out, or navigate away from a newly opened update page to
satisfy that gate.

The two retained-view cases explicitly keep notifications enabled. After the
existing preservation and HTTP controls, their native tab inventory must show
exactly one owned `update/update.html?version=<current>` tab for a version
ending in `.0`, or no owned update page for a patch version. No test opens
that page itself. The runtime, historical pins and deadlines are unchanged.

## Current upgrade matrix - 5.7.9

The historical 5.4.14 case is retained. The recent case upgrades the actual
5.6.9 release at `91031a020ee4ef166fd86dcf07115670a8475b42` to 5.7.9.
The pin matches the previously packaged 5.6.9 runtime.

Fresh Options readiness, original Focus deadlines, spent Daily Limits, native
blocking and the existing Stop/completion-sound controls remain required.
Existing saved Whitelist rows and their IDs are not rewritten.
Inventory is **139 = 122 core + 14 lifecycle + 1 overdue + 2 upgrade**;
macOS smoke remains 24 per architecture. Scenario 90 checks new Whitelist
validation and aliases plus native blocking and retained Focus scope.
Sections below retain historical matrices.

Scenario 91 checks the four-character minimum through the real worker and Options
editor, rejected-write atomicity, and continued use of saved short targets and budgets.

## Upgrade matrix — 5.6.2

| Case | Actual source package | Source commit | Focus completion control |
| --- | --- | --- | --- |
| `67` | 5.4.14 | `fd72823d413a588d9d345575e07b2d5d3e3b3bcc` | Existing five-minute session and real Popup Stop |
| `67-5.6.1` | 5.6.1 | `252f9dec64e4ab41862f9ad4276cbc529f24b626` | One-minute session reaches its original native alarm deadline |

The preparation command below builds both packages with their historical AMO
packagers and verifies each archive, commit, manifest and extracted runtime.
Each case owns a separate persistent profile. A missing source-version entry
cannot silently use the other package. Current inventory is **73 = 70 core +
1 overdue + 2 upgrade**; both macOS smoke sets remain 24 cases.

Both transitions require fresh current Options to work before any retained old
Options document is reloaded. The recent case opens that new document through
the actual Popup Scheduled focus link (`target="_blank"`); the ordinary Options
button may focus an existing tab. Reports preserve the retained/closed branch,
paid state, exact Focus deadline, spent limits, real rule edits and native DNR
navigation controls.

The recent case also preserves sound=true. A passive parent-process
ExtensionActivityLog listener observes the real completion alarm across the
update. The existing Firefox sound observer is installed on the current event
page from the fresh Options view before the old tab reload. It requires one
AudioContext, two native ended events, a non-silent analyser signal, advancing
native audio time and successful context closure. Original audio promises,
nodes, timers and event delivery remain intact. The observer stays installed
through subsequent rule and budget controls to reject duplicate playback.

This is an open-Options upgrade test, separate from native idle-wake coverage;
it does not establish physical speaker output or Android store-update behavior.
Upgrade now receives the same native PulseAudio backend as core. Scenario/job
deadlines and the zero-retry policy remain unchanged. The 5.6.2 target
requires a fresh native CI run after this release metadata update. Earlier
sections below retain the historical fixture and its then-current validation counts.

## Current acceptance extension — 5.5.9

Scenario 67 additionally reads the rendered current Options view, verifies both
saved rules and usable controls, reloads the pre-update tab if the browser retains
it, and saves then restores an actual rule toggle. The report records
`retainedOptions: reloaded` or `closed_by_browser`; the latter does not establish
coverage for a stale retained tab. Failed view probes attach their local recovery
report. This adds assertions to the existing scenario; inventory, deadlines and
retry policy are unchanged. Native execution of the new assertions is pending.

The sections below describe the original preservation fixture and its historical
validation, not acceptance of the 5.5.9 investigation candidate.


Tests only, based on `8cef9a19114cd8e521d7e111f0faa6ff825a783c`. Runtime remains **5.4.15**.
Current inventory: **65 = 63 core + 1 overdue + 1 upgrade**. CI runs the new
`upgrade` group separately, and the existing required `e2e` check requires all
three groups. Existing test deadlines and retry policy are unchanged.

## Actual previous package

`upgrade-baseline.json` pins **5.4.14** at
`fd72823d413a588d9d345575e07b2d5d3e3b3bcc`. Preparation uses that commit's
actual store packager, verifies its build receipt and archive SHA-256, checks
ZIP CRC, and records hashes of the extracted runtime files. It does not edit
a current manifest to pretend to be an older release.

`prepare-upgrade-baseline.mjs` fetches the exact commit if missing from a shallow
checkout, creates an isolated detached Git worktree, and removes that worktree
after success or failure. The old runtime and receipt live under
`RUNNER_TEMP` / the system temporary directory, outside the repository; only a
small ignored pointer is written to `e2e/upgrade-baseline.local.json`, outside
the runner output directory so Playwright cleanup cannot remove it.
CI exports `BD_PREVIOUS_EXTENSION_PATH` for the next step. Keeping the historical
source outside the repository also prevents Node from discovering its old tests.

From the repository root, before running the new group or a full suite:

```bash
node e2e/prepare-upgrade-baseline.mjs
cd e2e
npm ci
# Set BD_FIREFOX_BINARY and BD_GECKODRIVER to the installed developer tools.
BD_E2E_GROUP=upgrade xvfb-run -a npm run test:headed
```

When `BD_EXTENSION_PATH` is set, the target is the unpacked current store
package. CI already builds it before preparing the previous runtime. The
previous package reader verifies its pinned version, commit and runtime hashes
again immediately before use.

## Native transition and assertions

Firefox installs the old XPI persistently, then installs one new unsigned XPI
with the same Gecko ID using native WebDriver `installAddon(..., false)`.
The parent-process ExtensionActivityLog observer records the actual background
`runtime.onInstalled` delivery. Browser PID, profile, AddonManager install date
and extension ID must stay unchanged, and the addon must remain non-temporary.
This requires Developer Edition/Nightly with the existing isolated development
profile settings. `BD_SIGNED_XPI` is rejected for this scenario because one
signed target cannot supply the required pair of development packages.

Before replacement, the real old runtime receives two rules, multiple list
assignments, Pro test credentials, a non-default setting and spent Daily Limit
budgets of 45/60 seconds and 840/1200 seconds. The old Popup starts a real
five-minute Focus session; its schedule is saved through the production router.
A durable marker distinguishes preserved storage from a fresh fixture.
There are no fixture writes after the update.

Acceptance requires exactly one native update event with the correct previous
version and extension ID; preserved rules, lists, revisions, credentials,
settings, usage and migration journal; unchanged active Focus and deadline;
and the expected native DNR rules and native alarms. The browser timezone keeps
this preservation case away from a legitimate local-day rollover without
changing the host clock.

The reopened current Popup must acknowledge readiness and accept one real Stop
click. The remaining 15 seconds are then consumed by a real foreground tab,
with a future native Daily Limit alarm and actual DNR blocking at exhaustion.
The inactive list's 840 seconds must remain unchanged. A final event read rejects
late duplicate deliveries. Node negative controls reject install, same-version
reload, restart, different ID/profile, duplicate events and lost state.

## Verification and scope

- `npm run check`: **2238/2238** Node tests, extension validation and 70 contrast
  pairs passed. All 65 scenarios enumerate; enumeration is not execution.
- The pinned historical package prepares from a fresh shallow checkout. A
  real-Git regression checks private worktree cleanup after success and a
  controlled build failure while preserving the current checkout.
- Native Linux headless **Firefox Developer Edition 158.0b2 / geckodriver
  0.37.1** passed scenario 67, **1/1**, with one real update event and the same
  PID, profile, ID and install date. Spent usage was **45 -> 45 -> 60** seconds;
  the other profile remained at **840** seconds. Focus retained its exact
  original end time. The report includes native identities and before/after
  state, and `67/native-version-upgrade.json` retains the detailed evidence.
- The preceding 64-scenario base passed in
  [run 40307429560](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/40307429560).
  Full headed CI including the new `upgrade` group remains pending after the
  owner applies and pushes the patch.

This tests native development-package upgrade behavior. It does not establish
signed store automatic-update delivery, Edge/Safari, Android, macOS or minimum
browser-version acceptance. Runtime sources, manifests, version and
`update/update.js` are unchanged.
