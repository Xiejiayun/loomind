# Pitch audit and delivery plan — 2026-12-11

Baseline: `9e492d2` on `main`. Scope: clicking Pitch, offline compilation, AI editing,
studio/presentation, and PPTX delivery. Preserve the existing 30-slide / 128 KiB
persistence contract, read-only behavior, and original mindmap. Each implementation
step is a separate PR to `main`, followed by the existing production workflow and
health checks before starting the next step from updated `main`.

## 1. Interaction and request reliability

Confirmed from current code:

- Studio and presentation reuse one index for different arrays when slides are
  hidden. The bottom Present control and returning to Studio can select the wrong page.
- Speaker Notes does not select the notes tab after opening Q&A.
- Initial Shift+Tab can escape the modal; drag controls have no keyboard sensor.
- Async requests only check mounted state. Superseded or dismissed results can
  reopen slide-scoped panels, and cancellation of an older synthesis can persist
  its partial deck while another operation is running.
- Image upload suppresses decode failures and can apply a stale picker callback.
- The mobile top Present control loses its accessible name when text is hidden.
- First-time card image insertion drops the uploaded resource from its atomic
  update; a real browser upload exposed an empty image after closing the picker.
- The word fragment `art` classifies Quarterly/Startup as art guides. This narrow
  content fix was pulled into step 1 after the existing PPTX regression exposed it.

Acceptance: browser regression of both presentation entry/exit paths with hidden
slides, initial reverse Tab and restored trigger focus, Q&A → Notes, keyboard
reordering, and meaningful request ownership tests. Failed uploads remain actionable.

## 2. Content fidelity and evidence

Reproduced against actual modules:

- Offline timeline compilation silently loses steps after five, including their
  text in the serialized deck. Risk/action rows and total deck limits also need
  explicit coverage handling.
- Converting an ordinary comparison table to a quadrant invents impact/effort
  positions by cycling through quadrants.
- Table conversion assigns the first cell's evidence status to combined content,
  so an unverified placeholder can become source-backed.
- Quote verification accepts a polarity reversal: source “The product does not
  reduce costs.” accepts “The product does reduce costs.” through word overlap.
- Legacy Director's Cut ordering, hidden branches and approved titles are ignored
  by the current deck resolver. Existing editorial choices must remain effective.
- The executive overview can promote a single branch's callout or summary to the
  whole deck's governing thought and cut its headline at a semicolon. Prefer
  genuinely global source material and retain complete statements.
- Conversion can lose retained callout warnings, extra chart data, and metric
  sample/change context. Quote implications must retain their original evidence
  status. Preserve these in the slide or delivered notes, with explicit disclosure
  when the notes capacity is exceeded.
- Valid empty labels and maximum-length IDs can produce invalid converted or
  repaired slides. Automatic rhythm changes can also discard secondary evidence
  blocks; changing visual rhythm must preserve source material.

Acceptance: ordered overflow coverage or explicit limit disclosure, no invented
semantic positions, conservative evidence status, exact quote validation, and
render/export tests retaining caveats. Bounds remain enforced.

## 3. AI completion and source freshness

- An approved three-slide outline can finish successfully with one returned slide.
  Require expected index coverage and report incomplete output explicitly.
- Adding a new child beneath a source branch leaves every slide marked fresh;
  source hashes omit direct child identity/order. Cover structural changes and
  bounded dependency sets without introducing recursive quadratic hashing.
- Unsupported headline figures can remain visible with caveats recorded only in
  notes. Include flagged surfaces in delivery readiness, preserving uncertainty.

Acceptance: missing/duplicate/malformed slide stream cases, structural insert /
remove / reorder staleness, and warning propagation through presentation/export.

## 4. Responsive UI and measured performance

Initial Chromium diagnostic on the same Windows host, production build, desktop
1280×900, 60 root sections × 8 details (541 nodes): the 30-slide deck mounts 31
slide renderers and 2,535 dialog elements. Click to second animation frame was
621.7 ms cold and 307.5 / 264.5 / 250.9 ms warm. Cold long tasks were 286 and
255 ms. These are local diagnostic samples, not field Core Web Vitals or a
cross-device promise. No page errors were observed.

Review of the saved mobile screenshot confirms that Presenter Notes has a separate
mobile panel. The original probe inspected only the hidden desktop aside; the actual
mobile issues are overlap with the presentation controls and missing timer controls.
Overview focus can reach underlying controls. Source badges and
Sync icons also lose accessible names when their text is hidden. Audit the remaining
mobile controls, menus, contrast and dense content.
Also inspect scaled-stage scrolling after focus moves to an inline image control;
a failure screenshot showed content shifted inside an otherwise correctly sized frame.
Reduce initial work based on these measurements, keeping slide accessibility and
thumbnail navigation intact. Re-run the same diagnostic and inspect screenshots
at desktop and narrow mobile widths. Run appropriate browser and package consumer
checks in addition to repository gates.

## Delivery evidence

### Step 1 — released

[PR #256](https://github.com/Xiejiayun/loomind/pull/256) was squash-merged as
`5352c6800f9942aea0a9a2b204cbc73049ef8172` after rebasing onto the adaptive-layout
and JPEG MIME fixes. [Final CI](https://github.com/Xiejiayun/loomind/actions/runs/48810841328)
passed, including the actual SDK package consumer. [Production deployment](https://github.com/Xiejiayun/loomind/actions/runs/48811537957)
passed the recovery snapshot, checked-main build, production domain/API smoke and
new 100% Worker version checks.

Local verification on the integrated code passed lint, typecheck, 943 unit tests
and build. The 22 Pitch/PPTX/PNG browser scenarios passed collectively in Chromium
and WebKit. A WebKit keyboard-sort retry exposed a test sequence that dropped only
21 ms after movement, before DnD confirmed its collision target. The test now waits
for pickup and the announced target, retaining every original ordering/visibility
assertion; 10 WebKit and 3 Chromium repetitions passed. Production behavior was
unchanged by that test synchronization fix. An earlier unrelated PDF exploration
reported four font requests instead of two; this work did not change or waive that
assertion and does not claim the entire browser suite passed.
After deployment, the existing signed-in browser session reloaded the live map,
opened Pitch, entered Present, advanced a page and returned to the same Studio page.
This verifies that path on the production assets; it is not a fresh Google login test.

The implementation PRs and workflow runs are the source of truth for merge and
deployment status. Local fixtures do not establish production Google login, real
provider output quality, or native PowerPoint rendering. Record those limits
separately from automated checks; do not describe subjective perfection as a test
result.

### Step 2 — released

[PR #258](https://github.com/Xiejiayun/loomind/pull/258) was squash-merged as
`959922de9ff5bd769f1f5573679d49d71ce39cc4`.
[CI](https://github.com/Xiejiayun/loomind/actions/runs/48816449745) passed, including
the installed SDK consumer. [Production deployment](https://github.com/Xiejiayun/loomind/actions/runs/48817507196)
passed recovery, checked-main build, domain/API health and 100% Worker version
checks (`6adfbc89-b9c8-464e-8896-7563ebc409f8`); no D1 migration was pending.

The round preserves ordered content overflow, existing Director's Cut choices,
global overview meaning, evidence warnings, chart data and metric context. Quote
validation requires one contiguous source passage, including its original negation.
Deck and notes limits are disclosed rather than silently losing material.

Local lint, typecheck, 1,004 unit tests and build passed. The 26 relevant browser
cases passed (13 Chromium at 320px and 13 WebKit at 390px); actual PPTX XML tests
checked delivered evidence and notes. On the existing production Monet map, the
overview now uses the global selection description rather than one local caveat;
Present, next page and return to Studio retained page 2.

### Step 3 — implementation and acceptance

AI completion must match the approved outline exactly. Invalid, duplicate,
out-of-range or incomplete slide events are errors; explicit Stop still preserves
the partial draft. Resuming must retain the original source versions of saved pages.
Byte compaction preserves the approved page count and discloses omitted detail.

Versioned subtree fingerprints include child content and order, local summaries,
global relationship context and a sheet-title fallback. Real body and diagram
references count as dependencies even if page-level metadata omitted them. Bounded
metadata may use a recorded ancestor, while deleted references remain detectable.
Legacy or missing fingerprints require review; opening a deck does not migrate or
rewrite its saved content. Resume keeps old provenance even when verification
prunes a deleted reference or moves its content into plain speaker notes.

Unresolved claims and unsupported title figures must stay visible in presentation
and PPTX, including after layout overflow or with full notes. Shared warning
collection drives readiness, footer labels and delivered reasons. Validation must
include malformed/incomplete streams, a real open SSE response canceled with Stop,
source structure and metadata changes, and actual PPTX output.
Warning identity must distinguish different claims with identical warning text and
must survive a new list item reusing an old overflow item's position.

Local lint, typecheck, build and 1,094 tests in 102 files passed. The installed SDK
tarball consumer passed Node exports, AI streaming, editor CSS, React editing and
Chinese PDF export. One unmodified D1 multipart-snapshot test exceeded its existing
5-second limit while build/typecheck ran concurrently; the subsequent full test
run passed without changing its assertions or timeout.

All 30 distinct browser cases passed across Chromium 320px and WebKit 390px. The
first run passed 29; its WebKit live-stream fixture omitted `X-Loomind-Locale` from
allowed CORS headers. The retained trace identified that test-server rejection.
After correcting only the fixture header list, all four stream-integrity browser
executions passed with unchanged assertions, including real HTTP disconnection on
Stop and persistence/reopen of the partial draft. PPTX tests inspect actual OOXML;
native PowerPoint rendering and real provider output quality remain separate checks.
