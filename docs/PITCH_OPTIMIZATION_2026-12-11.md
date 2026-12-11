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

The implementation PRs and workflow runs are the source of truth for merge and
deployment status. Local fixtures do not establish production Google login, real
provider output quality, or native PowerPoint rendering. Record those limits
separately from automated checks; do not describe subjective perfection as a test
result.
