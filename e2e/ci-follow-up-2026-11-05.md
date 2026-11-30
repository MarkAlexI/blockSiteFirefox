# Firefox native CI follow-up — November 5, 2026

Inspected [run 41916846967](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/41916846967),
commit `cdf55abb5bfcd52014e6d00e50b10d15fb02ab57`.

Both native macOS smoke jobs passed **24/24**, including the final report-body
verification. Downloaded reports identify Darwin/arm64 and Darwin/x64, Firefox
158.0, and 24 started/passed bodies with zero blocked or unrun scenarios.
Linux upgrade and overdue also passed. Extension CI passed.

Linux core failed **before packaging or running any scenario**: the two-minute
audio preparation step was still downloading PulseAudio dependencies from
`azure.archive.ubuntu.com` when its step deadline expired. The log does not show
an audio assertion or a product scenario failure.

The Linux setup now uses the official Ubuntu HTTPS mirrors and bounded APT
transport settings already used by the Chromium workflow. PulseAudio is installed
only for core, during dependency setup. `--no-install-recommends` avoids unrelated
recommended codec/video driver packages. The separate two-minute audio step now
only starts and validates the existing real PulseAudio sink.

No audio backend, browser test, scenario deadline, retry, Mac runner, required
aggregate or runtime source changed. Extension version remains 5.5.9. A new Linux
core run must confirm installation and actual native audio scenarios; local
workflow validation does not establish a successful hosted APT download.

## November 30, 2026: canonical mirror failure

[Run 46421139241](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/46421139241)
on `a5f02e056aeb273053d5118bcb36527946966888` still has failed Linux setup
jobs after reruns: both configured Ubuntu HTTPS endpoints were unavailable,
and `apt-get update` exited 100 before packaging or any browser scenario.
The mirror list had discarded the image's default Azure endpoint entirely.

The setup now keeps the two canonical HTTPS mirrors first and restores
`http://azure.archive.ubuntu.com/ubuntu/` at priority 3. APT tries it only after
the earlier mirrors fail; existing Ubuntu signing keys and authentication checks
are preserved. The historical slow Azure path therefore remains a last fallback.

Both Linux setup paths pass transport options directly to every APT invocation:
one retry and 15-second HTTP/HTTPS timeouts, with update error-mode `any`.
These reduce the former configured 2 retries/20 seconds and cannot be overridden
by image config files sorting after `80blockdistraction-ci`. Effective options
are logged with `apt-config`. Package lists, required installs, browser pins,
scenario deadlines/retries, runners and aggregate gates are unchanged.

The [APT mirror contract](https://manpages.debian.org/trixie/apt/apt-transport-mirror.1.en.html)
defines priority order and automatic failover. The
[runner image configuration](https://github.com/actions/runner-images/blob/main/images/ubuntu/scripts/build/configure-apt.sh)
also documents late config files overriding earlier transport settings. The old
run did not log its effective options, so an actual override in that run is not
claimed.

The same source already passed headed Firefox 128 **15/15**, including cold DNR
66, in [run 46428644957](https://github.com/MarkAlexI/blockSiteFirefox/actions/runs/46428644957).
Overdue **1/1** and upgrade **2/2** also passed. That run was subsequently
cancelled; its partial core/lifecycle/macOS results do not supply a full green CI.
The setup change still needs its own complete hosted run. Local APT failover
controls validate the transport path, not public mirror availability.
