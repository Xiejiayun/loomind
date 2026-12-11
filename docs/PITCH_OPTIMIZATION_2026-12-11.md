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
