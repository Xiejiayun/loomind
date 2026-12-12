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

### Step 3 — released

[PR #259](https://github.com/Xiejiayun/loomind/pull/259) was squash-merged as
`3d2b887c713683ad3679cf033dcf25e04a1a8559` after
[CI](https://github.com/Xiejiayun/loomind/actions/runs/48823798613) passed, including
SDK consumer verification. [Production deployment](https://github.com/Xiejiayun/loomind/actions/runs/48824772105)
passed recovery snapshot, main/SHA checks, domain/API smoke and active-version
verification. Worker `57f1ec67-7da6-431d-a6f7-abe59e190401` became active at 100%;
no database migrations were pending. The existing production browser session
reloaded the Monet map, opened Pitch, advanced in Present and returned to page 2
in Studio without changing the map.

### Step 4 — controlled baseline and acceptance

Use the same saved 30-slide, 541-topic document for both measurements, without
recompiling its content. Fixture SHA-256:
`62085f7801debee6b02fbf347f166ff280e388112aa607c1ed8fce5e18eaaecb`.
The before build contains the validated step-3 source later committed as `6e99cba`;
its index SHA-256 is `77249f17f244a8637189511702f675987648e0ecdfc1ff2181ca7633f074a8b5`.
The first report captured the preceding HEAD while these changes were staged;
the build hash and unchanged raw measurements are retained in the local evidence.

On the same Windows host, Chromium 153 at 1280×900, click to the stage's second
animation frame took 377.3 ms cold and 91.0 / 114.5 / 88.7 / 85.4 / 85.6 ms warm
(median 88.7 ms). Every opening mounted 31 renderers and 2,525–2,527 dialog elements.
Cold long tasks lasted 165 and 148 ms. This is a local paint proxy, not field
Core Web Vitals. No competing local builds ran during measurement.

Chromium 320×640 and WebKit 390×844 both showed 18 px vertical overlap between
notes and the wrapped presenter controls. Notes lacked their own close and timer
controls. In the overview, focus escaped in 5 of 36 sampled positions; ArrowRight
changed the underlying slide. Headline editing kept zero ancestor scroll offsets;
the previous image-control focus concern needs a separate explicit regression.

Acceptance: fewer initially mounted thumbnail renderers while retaining all page
and sorting controls; named navigation and selection state; isolated Present
overview focus and shortcuts; ordinary Studio overview region; non-overlapping
mobile notes and controls with close, pause/resume/reset and safe-area spacing;
stable scaled-stage geometry during native control focus. Recheck the same saved
fixture at 1280px and UI interactions at 320px and 390px, alongside all earlier
Pitch browser regressions and full repository/package gates.

Cross-review also identified stale subtree diagrams: the old SVG cache skipped
folded descendants even though the renderer expands them, omitted image assets
and relationships, and used a narrower topic lookup than the renderer. The
thumbnail comparator omitted relationship changes too. This round must invalidate
on the actual rendering inputs and verify changed SVG content, while keeping
cache growth bounded. Check the stage with notes open in short landscape viewports
as well as portrait layouts.

Browser checks also reproduced a host offline-save alert covering the top Present
button at 390px. Keep the error state available after exiting Pitch while placing
the fullscreen presentation above the host notification layer. The modal overview
must explicitly expose `aria-modal` in addition to its working focus scope.
At 844×390 with notes open, the stage's old minimum scale forced a 108px-high
slide into an 80.5px clipping container, cutting 27.5px. Fit actual available
space and reuse side notes in short landscape layouts to preserve stage area.
Continuous-frame inspection at 667×375 in WebKit additionally found a flex
min-content/ResizeObserver feedback loop: the container initially crossed the
viewport and shrank by 16px across several frames (93ms after the first sample).
Explicit `min-width: 0` on both stage containers removes that sizing dependency;
check container bounds immediately as well as the final scaled renderer.

Local lint, typecheck, build and 1,107 unit tests in 103 files passed.
Thirteen new SVG/cache regressions inspect actual output after folded descendant,
asset, relationship, summary, style and theme changes, and verify bounded eviction
and reuse after deck-only changes. The actual SDK tarball consumer passed Node
entry points, AI streaming, editor CSS, React editing and Chinese PDF export.
All 45 browser executions passed: 20 each in Chromium 320px and WebKit 390px,
plus five at desktop 1280px. The notes case also checks 844×390 and 667×375,
the retained host error, the top Present entry and restored focus. Earlier failing
traces were retained; assertions were preserved while fixing the product.

Thumbnail contents now load near the viewport while every labeled navigation and
sort control stays mounted. Selected and next previews load immediately, and
loaded previews remain available. Stage memoization excludes presenter timer
rerenders, and source extraction waits until Setup. Overview uses a modal focus
scope in Present and an ordinary named region in Studio. Notes have localized
close/timer controls, safe-area spacing and a short-landscape side layout.

After the final two flex-sizing classes changed, the affected notes flow passed
again in all three browser configurations, including immediate container bounds.
Four landscape captures passed with complete slides: 484×272 at 844×390 and
319×179 at 667×375. In WebKit 667px, the stage and 335px container remained stable
for all 20 recorded frames; the earlier resize feedback loop was gone.

The unchanged fixed-document performance probe passed all three cases on the
same host/browser with no competing heavy work. Cold opening fell from 377.3 to
176.6 ms (53.2%); warm median fell from 88.7 to 52.7 ms (40.6%), with an after
range of 50.1–58.1 ms. At the second-animation-frame measurement endpoint, mounted
renderers fell from 31 to two and dialog elements from 2,525–2,527 to 1,188.
The two renderers are the active stage and eager selected thumbnail; other visible
previews load afterward, so this is not the final settled renderer count.
Both mobile probes measured zero notes/control overlap (previously 18px), zero
overview focus escapes in 36 samples (previously five), and no underlying slide
change from ArrowRight. These are local diagnostic results, not field Web Vitals.

### Step 4 — merged; production confirmation follow-up

[PR #260](https://github.com/Xiejiayun/loomind/pull/260) was squash-merged as
`f7dd56ed53f7c33280a80db835584b8a21c12654` after
[CI](https://github.com/Xiejiayun/loomind/actions/runs/48832152198) passed all checks,
including the installed SDK consumer. Both attempts of
[production run 48833091013](https://github.com/Xiejiayun/loomind/actions/runs/48833091013)
passed recovery, main/SHA, upload and domain/API smoke, but failed the final active
version confirmation. Both reported no D1 migrations to apply. Uploaded version
IDs were `47c3f83f-5c40-4fac-af4e-c2ff0e46f5c9` and
`fb3a5477-e400-4800-9391-fff86707ebd8`. Neither failed workflow is reported as a
fully verified deployment.

The production browser reloaded the new Pitch controls and verified Present,
notes pause/reset/close, modal overview focus restoration and navigation isolation,
then returned to the same page in Studio. The original map was not edited.
That confirms the served UI path, not the Worker traffic allocation.

Wrangler 4.164.0 emits the array shape expected by the guard, which reads it only
once less than a second after deployment. Delayed visibility is a plausible cause,
but the original raw observation was not retained, so it remains unproven.
An independent follow-up records the expected uploaded version, checks its exact
100% allocation and commit tag with bounded read-only observations, and retains
sanitized failure diagnostics. Preserve every existing release and recovery gate
before proceeding with step 5.

### Step 4b — deployment verification acceptance

The follow-up captures exactly one successful Wrangler `Current Version ID`,
preserves the post-deploy phase before parsing, and requires that exact new version
at 100% with a `workers/tag` equal to the full approved SHA. Only the previously
recorded 100% version or an empty list may be re-read, at most seven times with
five-second intervals. Unexpected versions, split traffic, malformed responses,
read failures and mismatched tags fail immediately. The workflow retains only
allowlisted target/last-observation JSON artifacts for seven days; recovery,
main/SHA, D1 and production smoke controls remain intact.

Local lint, typecheck, build, 1,107 unit tests and all 53 required script tests
passed. Thirteen new verifier tests and one scope test cover the exact-version
contract, bounded waiting, malformed/unsafe inputs, capture CLI failure and
restricted artifacts. The existing temporary-Git-repository script tests needed
process-local `core.autocrlf=false` on Windows to match Linux CI; no global config,
assertion or production check was changed. Actual Cloudflare confirmation remains
pending the protected workflow after merge.

### Step 4b — released

[PR #261](https://github.com/Xiejiayun/loomind/pull/261) was squash-merged as
`197d46ab46e178c02a273dec160f8fdf60daa419` after
[CI](https://github.com/Xiejiayun/loomind/actions/runs/48837060746) passed the scoped
checks, including release script tests. Its workflow/script-only scope correctly
skipped the SDK consumer. An explicit dispatch of the existing
[production workflow](https://github.com/Xiejiayun/loomind/actions/runs/48837644664)
passed all gates and domain/API smoke with no pending D1 migrations. Its first
observation confirmed uploaded Worker `a5b43558-01d6-45bb-893b-dca103707b3d` at
100% and the exact approved SHA tag. The prior version was the second step-4
upload, `fb3a5477-e400-4800-9391-fff86707ebd8`. The sanitized artifact records the
actual observation. This confirms the current deployment including step 4;
it does not retrospectively prove why the earlier two confirmation reads failed.

### Step 5 — dense slide readability and delivery layout

Actual screenshots of a schema-valid mixed-content fixture exposed content being
clipped in both desktop and narrow views: a five-item structured list loses the
first title and last item, and an eight-row comparison table only shows its first
rows. Review card-body fitting too. The fixed 1600×900 content regions must account
for rendered text, with readable bounds and explicit retained overflow rather
than cutting lines. Align browser and PPTX treatment and verify actual output.
Correct the light-theme
unverified table label: computed amber-on-white contrast was 3.19:1, though that
cell was in a clipped row, so confirm it on a visible short-table fixture too.
The visible presentation warning footer passed at 8.15:1.

Implementation starts from deployed `197d46a`. The clean production build is
frozen for before/after comparison (index SHA-256
`30c6853b7cab4ba250b9e697755ae555e2786d62435c723b60c3f063c2835684`). The two saved
fixture files are imported directly; the earlier exploratory script established
no browser exception, not visual acceptance.

Shared list/table/card text boxes must account for typography, badges, evidence,
images and controls. HTML and PPTX consume the same display text and geometry,
with explicit excerpt/notes disclosure and ordered original detail in bounded
delivery notes. Source indexes and card IDs continue to address the raw edit
target. Opening, presenting and exporting must not write computed excerpts or
derived notes into saved source. A declared card image keeps its reserved box
even when fetching fails, with an explicit placeholder and delivery report.

AI verification currently persists `normalizedSlide`, turning display limits
into lost editable source. Return the semantically verified original clone;
retain `normalizedSlide` as the existing computed display API. The independent
128 KiB budget and approved slide count remain enforced. Only a genuinely
over-budget deck may use the existing bounded projection as a final capacity
fallback after the ordinary notes/text passes; the capacity notice and warning
archive remain mandatory. Already truncated saved source cannot be reconstructed.

Native PowerPoint 16.0.20729.20032 successfully rendered a separate, explicitly
synthetic 17-slide export at 1600×900 through hidden read-only COM opening without
changing the source file. This establishes a native rendering path for step-5/6
comparison; it is not acceptance of the dense-content fixtures themselves.

The frozen dense fixture's actual UI-exported PPTX then confirmed overlapping
two-line headlines/subheadlines and table rows extending through the footer in
PowerPoint. Include shared headline/subheadline text boxes in this round rather
than preserving separate export height guesses. All 48 browser before states
across two themes, Chromium/WebKit and desktop/narrow viewports reproduced the
known body clipping. Those are baseline failures, not acceptance passes.

### Step 5 — implementation and validation

Lists, tables and cards now share source-addressed text boxes, typography and
reserved evidence/image/control regions across HTML and PPTX. Header and footer
geometry also match. Wide Latin runs receive a conservative width guard; excerpts
keep grapheme boundaries, full authored source stays editable, and derived notes
disclose their own capacity limit. Missing table cells stay blank, declared failed
images keep their slots, and card moves address the original card IDs including
neighbors omitted from the display. Warning ink accounts for the actual surface.

AI verification preserves original text/counts within the existing deck budget.
Only generation or an explicitly stopped generation may compact a genuinely
over-budget result with a visible notice. Normal edits and accepted proposals
validate the complete candidate including its timestamp; rejected saves keep the
draft/proposal and error. Inline edits can be shortened and retried or canceled.
The public AI helper and source/display distinction are documented in PACKAGES.md.

Local lint, typecheck, complete build and 1,133 unit tests passed, followed by 71
editor Pitch tests on the final UI changes. Actual SDK tarballs installed outside
the workspace passed Node/AI entry points, CSS, React editing and Chinese PDF
export. The existing browser test exposed a header Enter regression introduced
during the shared-layout refactor. Restoring the original single-line headline
and subtitle inputs fixed it; both mobile engines plus the affected desktop
focus path passed five final-build executions with the original assertions.
The final production build index SHA-256 is
`2faf54de67533ea3ccc6c50faba7193ef06089a0f3b021009e6e69de14f50e79`.

The existing 45-case browser run passed 43 cases; its two Enter failures passed
on the corrected build along with three focus cases. The new 36-case matrix
passed 35 initially; the remaining failure was a test image route installed after
thumbnail loading began. Installing that route before import fixed it, and all
12 affected image/edit cases passed across both engines and desktop/narrow views,
including subtitle Enter/Undo and retained rejected drafts. Original failures and
assertions remain recorded. The unchanged immutable fixtures produced 48 visual
states with zero clipped text slots, measurement errors or page errors. A separate
review inspected all narrow screenshots and representative desktop views.

Native PowerPoint exposed a 1.454pt right overhang for unbroken wide-character
card text. A read-only inset sweep found 2pt was the smallest sampled reserve that
fit, keeping exact text, font, line spacing and outer shape. The final exporter
adds that reserve only to multi-line dense text; its 18 focused ZIP/export tests,
typecheck and lint passed. Four final browser exports passed source, geometry,
text and image-slot checks. Their actual downloaded PPTX files produced 14 native
PNGs and 216 text measurements with zero API errors; all 200 measurements in the
non-chart scope fit their shape or table's available inner dimensions. Twelve
relevant PNGs were reviewed. Both theme variants kept successful-image and failed-
image slots aligned. Native input/copy hashes remained unchanged and only the
test presentations were closed. Chart rendering remains step 6's responsibility.

The unchanged fixed 30-slide performance/interaction probe passed three cases in
a quiet window on the preceding UI-identical build (`5ecd1129…`). Cold opening was
212.2 ms; five warm openings had a 47.2 ms median and 42.4–56.4 ms range, with two
renderers and 1,190 DOM elements at the measurement endpoint. Notes/control overlap
and overview focus escapes stayed at zero. Compared with step 4, the single cold
sample is higher (176.6 ms previously) and the warm median lower (52.7 ms); this
does not establish a uniform speedup or a statistically established regression.
The final difference is export-only. Preserve a paired cold-opening comparison
for integrated acceptance. These local paint proxies use mocked external fonts;
they do not establish production Web Vitals or real-provider AI quality.

The repeated short excerpts, portrait text/control sizes and clipped trailing
Studio action found during visual review remain mandatory follow-up work in step 8.
This round establishes source preservation and bounded delivery, not completion
of every content-quality or mobile-usability issue.

### Step 5 — released

[PR #262](https://github.com/Xiejiayun/loomind/pull/262) was squash-merged as
`94028da2e68fa5c9df0f5b9026631d5f8ece885b`. PR CI passed all 1,135 unit tests and
the installed SDK consumer checks. Production run
[48849561056](https://github.com/Xiejiayun/loomind/actions/runs/48849561056) passed
the reusable gates, recovery-point checks, schema check, HTTP/API health checks
and exact version confirmation. No database migrations were pending. Worker
`00c8ca5e-c250-44c4-abf4-e785c28afe70` received 100% of traffic and its tag matched
the full merge SHA on the first observation. The sanitized verification artifact
was retained locally before cleanup.

A fresh production-page reload passed read-only Pitch entry, slide selection,
Notes, overview, presentation and return-to-Studio checks on the existing Monet
deck. Its four-card overview was visually inspected; no source content was edited.
All 1,997 local evidence files were copied and SHA-256 verified before the old
worktree was removed. Step 6 starts from the deployed merge SHA above.

### Step 6 — chart readability and numeric fidelity (released)

Follow step 5 with a separate PR from its successfully deployed main. Long units
currently repeat on every axis tick and can hide the numeric value. Multiple
series' direct labels collide, and sliced category/legend labels lack ellipses.
Give labels explicit width/spacing budgets, show long units once, and retain full
names and data in accessible descriptions, notes and native chart data.

The doughnut denominator fallback also displays a false total of one for all-zero
data and its minimum-angle slices draw false nonzero wedges. Cartesian minimum
bar sizes likewise need zero-value scrutiny. Inspect negative doughnut semantics
before choosing an explicit supported representation. Align PPTX unit semantics
and validate actual browser and native PowerPoint output without changing source
data to make a chart look populated.

The shared delivery contract preserves original data and accepts schema-valid
single-category charts. Missing or mismatched values produce an explicit incomplete
state. A negative or multi-series doughnut uses a disclosed signed grouped-bar
view in both outputs. An all-zero doughnut shows a neutral ring and total zero;
zero bars have zero numerical extent. Numbers outside the shared reliable native
range produce an explicit unavailable-range state with full raw data in notes,
instead of invented numeric chart data. `%` is a literal supplied unit, so 45 means
45%, not 4,500%. Native charts explicitly disable default share percentages and
use equivalent value/axis formats. Complete data is also available in the existing
normal-size Notes surface without overwriting authored notes.

Extraction regression tests exposed a second source defect: the optional magnitude
regex consumed the `m` in `ms`, turning `0.001ms` into `1000s`. Prefer complete units
before magnitude prefixes, retain original numeric precision and reject decimal
underflow or scaled values that overflow the finite source range. Chart ratios
that underflow to a false zero also use the explicit unavailable-range state.
The AI numeric verifier's former
absolute `1e-6` tolerance also accepted invented micro-values. Replace that with
relative floating-point arithmetic tolerance; exact grounded micro-values and
ordinary arithmetic noise remain accepted, while invented near-zero values are
quarantined. These fixes retain mixed-unit rejection and the existing parser's
accepted syntax.

Final delivery checks also reproduced two UI defects. Sixteen horizontal-chart
categories overlapped at 320px, so visible category labels now reserve enough
line height while all data marks and complete Notes remain available. Legal
repeated block IDs caused React to retain previous-slide chart data in the Notes
panel; its identity now includes the original block position. A real React
reconciliation probe verifies the old data disappears when changing slides.

Actual PowerPoint rendering exposed optional-decimal format codes producing bare
separators such as `45.%`, `1.ms` and `2.`. Native formatting now uses the shared
precision with fixed fractional places and a separate zero section; SVG retains
its trimmed display. Chart status wrapping also respects word boundaries when
a word fits, keeping the grapheme fallback for long unspaced text. These are
native-display fixes, not changes to stored chart values.

Further native checks found signed scientific labels touching category names and
long fixed-decimal ticks crowding one another. Scientific precision now follows
the source coefficient, capped at five fractional digits; native label budgets
use the actual padded text and reserve category spacing. Crowded direct labels
remain available in full Notes, and tick spacing uses integer multiples of the
same major unit without changing the domain. The spacing calculation divides
before multiplying so supported finite values near `1e307` do not overflow an
intermediate width calculation.

Final review also caught a regression before release: source lookups by repeated
block IDs caused a second native chart to reuse the first chart's labels, series
and values. Repeated slide IDs could similarly select a hidden page's data.
Native export now pairs layouts with source slides before filtering hidden pages
and pairs retained blocks by original position. Actual old/new exports and two
regressions demonstrate the failure and fix. The broader existing duplicate-ID
geometry and editing paths remain part of step 7; this correction prevents the
new chart delivery path from introducing data substitutions.

The native C00 chart fixture additionally reproduces a general visual-media
caption overrun with only 128 characters: its second caption line crosses the
lower card boundary. This remains an explicit step-8 slide-wide typography fix;
chart-internal bounds do not establish that surrounding captions fit.

### Step 6 — delivery validation

The final product source was rebased onto deployed main `6d67fbdf` (the independent
AI chat streaming change) without conflicts. Candidate 7's immutable web build
has index SHA-256 `954d57757f0e5eab1169aab559bde75edc8ef383dc7e9cfe344f8e5dcb8df0dc`.
Candidate 5 had already passed the complete 140-state Chromium/WebKit desktop and
narrow-viewport matrix plus six repeated-ID Notes transitions. The final affected
scope reran five complete browser workflows, covering 62 chart states, both themes,
scientific/finite-large values and dense Studio/Present access. Exact SVG mappings,
complete Notes, native chart caches, embedded XLSX cells, saved backups and page-error
checks passed. The three original fixture files remained unchanged.

Five actual UI downloads produced 58 native PowerPoint PNGs and 50 numeric charts.
Native assertions checked original series/category/value associations, every
nonempty value label, unchanged numeric domains, spaced major ticks, and label
bounds/collisions. All 98 nonempty labels passed. The 32 empty native doughnut-point
labels were deliberately disabled in favor of the adjacent value list. Crowded
Cartesian direct labels use Notes; all raw values remain in the native workbook.
Source and read-only copy hashes remained unchanged; only the
synthetic presentations were closed and the test Office process exited. The C00
dense chart now relies on Notes for its 12 direct values while preserving all marks.

There is a local diagnostic limitation: candidate 6's traced invocation stalled in
Playwright context teardown after its test body completed. Its original failure
trace and logs remain retained. Blank-page, download and smaller actual-app probes
passed with tracing, so the cause is unresolved. The final five workflows passed
with the CLI `--trace off` override; screenshots and all content assertions remained
enabled. The tracked configuration still retains failure traces, and CI diagnostic
uploads were not changed. Reproduce the chart suite after building with
`pnpm exec playwright test --config=playwright.pitch-charts.config.ts`.

Final local gates passed in sequence on this source: `pnpm lint`, `pnpm typecheck`,
all 1,199 unit tests in 111 files, `pnpm build`, and `pnpm run test:packages`.
The installed tarball consumer verified Node entry points, AI streaming, editor
CSS, a React edit callback and Chinese PDF export. The final rebuilt web index
matched the immutable browser/native build hash above.

The unchanged fixed 30-slide performance/interaction probe passed all three cases
in a quiet task window, with its normal trace configuration. First opening was
177.3 ms; five warm openings had a 46.2 ms median and 43.4–50.1 ms range. The endpoint
still mounted two slide renderers and 1,190 DOM elements. Mobile Notes/control
overlap, overview focus escapes and page errors were zero in the checked paths.
These are local second-animation-frame paint proxies with mocked fonts, not field
Web Vitals or a statistically established speedup. The paired cold comparison
remains part of step 9's integrated acceptance.

PR [#263](https://github.com/Xiejiayun/loomind/pull/263) passed all PR checks and
merged as `393eb26fdb615b037749f2332a939bc91a78d43a`. Production run
[48868946543](https://github.com/Xiejiayun/loomind/actions/runs/48868946543) passed
reusable CI, recovery capture, schema and HTTP/API checks, and exact version
confirmation. No migrations were pending. Worker
`164c4cdd-c616-40bf-9b18-1462c41538e1` received 100% of traffic and its tag matched
the full merge SHA on the first observation. The sanitized verification artifact
was preserved locally. A fresh production reload passed read-only Pitch entry,
slide selection, Studio/Present Notes, overview and return-to-Studio checks on the
existing Monet deck. This non-chart production smoke complements the local
synthetic chart validation above; it does not extend its scope. All 6,302 local
evidence files were copied and SHA-256 verified before the old worktree was removed.

### Step 6b — chart source association (released)

A separate five-case characterization reproduces an AI-verifier content gap.
With source Sensor A = 120 ms and Sensor B = 240 ms, the control passes, but so do
swapped values `[240, 120]`, the same values mislabeled as `%`, a value borrowed
from an unrelated topology count, and invented category names. The current gate
compares each number against one global set instead of verifying the category,
series, unit and value association. All four incorrect cases remain chart blocks
with no verification issues. This is independent of faithful rendering of saved
source data and requires its own PR after step 6 deploys.

This round aligns verification with the existing prompt's verified CHART CANDIDATE
contract. One structured candidate must establish every category, series, unit
and value together. Names and units match exactly except surrounding whitespace;
legitimate subsets and reordering move complete data vectors. Ambiguous source
identity, incompatible units, unsupported explicit citations/locators and mixed
candidate data produce a visible verification gap. References are inspected before
pruning, and accepted charts add the candidate parent and selected point topics to
the existing source-hash dependency union. Numeric coincidence alone is insufficient.

Compatibility change: prose, context notes, source passages and web-research
numbers no longer authorize an AI chart by themselves. Their supported facts
retain the existing text/KPI/table paths; chart-specific prompts request comparable
numeric topic properties. This is an unverified association, not an assertion that
the individual figures were fabricated. Ordinary opening, manual saving, importing
and exporting of saved decks do not invoke this AI verifier. Explicit AI generation,
resume and slide operations do, including operations that rewrite speaker notes.
Slide operations retain the original document until the user accepts the proposal.
The before/after speaker-script preview defect remains part of step 7.

Rejected charts become explicit gap blocks while valid neighboring content,
caption text, existing speaker notes and distinct prior warnings are retained.
The warning drives existing readiness and delivery surfaces and survives
placeholder caps and layout excerpts.

Final local validation passed lint, typecheck, 1,297 unit tests in 114 files,
53 CI/release script tests, build and actual installed-package verification. The
98 new unit cases cover tuple matching, attribution, duplicate labels, staleness,
three prose-source compatibility paths and HTTP SSE generation/resume/slide
operations, including a speaker-notes-only response. The installed consumer also
checks a compiler-generated chart and rejects swapped values through the compiled
public AI API. Its existing Node entrypoint, AI streaming, CSS, React editing and
Chinese PDF checks passed.

Four Chromium/WebKit workflows passed using controlled SSE, two initial slide
archetypes and desktop 1280x900 viewports. They check saved manual chart opening,
Before/After, unchanged backup after Discard, target-only changes after Accept,
reopening, and actual PPTX downloads with persistent warnings and author notes.
All four screenshots were reviewed. Source and built-asset hashes were unchanged
through the run, no page errors occurred, and the owned preview service stopped.
Run with `pnpm exec playwright test apps/web/e2e/pitch-chart-grounding.spec.ts`;
this acceptance used `CI=1 --retries=0 --workers=1 --trace retain-on-failure` to
require a fresh local server. It is not mobile or real-provider AI validation.

Earlier diagnostics are retained: two existing Worker history tests timed out at
5 seconds on the first full run; isolated diagnostics and the unchanged full retry
passed without altering assertions or timeouts. CI script fixtures initially
failed `git add` under the host's CRLF safety settings; all 53 passed with only
process-local `core.autocrlf=false`, preserving `safecrlf` and repository settings.

PR [#264](https://github.com/Xiejiayun/loomind/pull/264) passed all PR checks and
merged as `b691233a206c552b7a826a5af6a8d2badfdd2a19`. Production run
[48874450137](https://github.com/Xiejiayun/loomind/actions/runs/48874450137) passed
reusable CI, recovery capture, schema and HTTP/API checks, and exact version
confirmation. No migrations were pending. Worker
`c6ac4446-6c41-4de6-8e2b-47cf1b63c5fa` received all traffic with the full merge SHA
on the first observation. A fresh production reload passed read-only Pitch entry,
slide selection, Studio/Present Notes, overview focus return and return-to-Studio
on the existing Monet deck. The 6,362 local evidence files (832,409,598 bytes) were
copied and SHA-256 verified before cleanup of the merged worktree.

### Step 7a — source identity and guarded saves (released)

Legal repeated slide, block, card and quadrant IDs exposed distinct identity
failures: layout rectangles and overflow used ID maps, inline edits could change
multiple entries, and the Loro snapshot stored one payload for several pages.
The saved in-memory document could conceal that loss until snapshot reload.

Computed block/item ordinals now identify raw content, geometry, warning traversal,
ephemeral slots and native-export objects. Per-slide staleness uses a parallel raw
array; the compatibility ID map conservatively retains the strongest warning.
Persisted IDs and source data remain unchanged. AI single-slide actions accept an
optional source index and reject ambiguous ID-only requests before transport.

Editor saves pin their source deck and raw slide position, check current store state
before dispatch, and reject outdated callbacks visibly. Commands support guarded
slide indices and explicit source-position mapping for whole-deck reorder/replace.
Image/evidence failures retain the open review, and a rejected add/duplicate/delete
does not navigate. Full content editing and script-proposal preview remain 7b.

The existing per-slide CRDT format retains stable internal keys across edits and
reorders. Repeated instances receive distinct keys; ordinary new unique-ID pages
retain raw-ID keys for existing-client compatibility. Legacy whole-deck formats
retain their prior replacement semantics. Older clients can read duplicate instances,
but their old duplicate-ID writer remains unsafe; no mixed-version duplicate-edit
guarantee is made. Concurrent first creation of the same previously absent ID and
conflicting edits to one instance retain existing conflict semantics. Missing data
from an already-collapsed snapshot cannot be reconstructed by this fix.

Local lint, typecheck, 1,370 unit tests in 120 files, 53 CI/release script tests,
build and actual installed-package verification passed. Final lint/typecheck and
the frozen build include the navigation-timer adjustment that preserves an
unrelated deck-accent debounce. The installed consumer checked Node entry points,
AI streaming, chart association, React editing, CSS and Chinese PDF delivery.

Sixteen final browser executions passed in Chromium and WebKit. Eight new desktop
1280x900 executions cover repeated blocks/cards/quadrants, target-only image and
evidence edits, same-slide stale image rejection, independent actual IndexedDB
Loro binary decoding, two reloads, hidden-page Present return and out-of-order
same-ID AI responses. Eight retained density/capacity executions cover full-source
inline editing, IME, cancellation, reordering/undo and retained over-budget drafts.
Density used 320x640 / 390x844; capacity's existing helper uses 1280x900. All 16
saved screenshots were reviewed. Actual PPTX XML preserves distinct overflow
markers; this round did not repeat native Office rendering.

The immutable browser build's index SHA-256 is
`fc0964d720e097a57f6571074a8cb7bb657b21c1d0680bb4e707c284a37bc7c4`.
All 37 source and 66 built-asset hashes were checked at the browser boundary,
with the single test-action correction recorded separately. No page errors were
reported in the new workflows; owned preview listeners exited. Fonts used a
controlled empty CSS response and AI responses were controlled SSE fixtures, so
these results do not establish production-font or real-provider quality.

Earlier diagnostics remain retained. The first Chromium attempt passed three
workflows and failed one because the test clicked a hover-only quadrant delete
control without first hovering it. The original trace and screenshot were read;
adding that normal hover step made the full rerun pass without product changes,
forced clicks or increased timeouts. Initial command and in-place Loro-save
regressions were repaired and covered by the final tests; an earlier full-test
failure is retained separately from the successful complete run.

PR [#265](https://github.com/Xiejiayun/loomind/pull/265) passed all PR checks and
merged as `dd1e5c9afabd561b5166f9fa038673bcfd35ca71`. Production run
[48881863865](https://github.com/Xiejiayun/loomind/actions/runs/48881863865) passed
reusable CI, recovery capture, schema and HTTP/API checks, and exact version
confirmation. No migrations were pending. Worker
`f0a1fa61-f195-4232-a19c-a86dbdfad015` received all traffic with the full merge SHA
on the first observation. A fresh production reload passed read-only Pitch entry,
slide selection, Studio/Present Notes, overview focus return and return-to-Studio
on the existing Monet deck. The 6,532 local evidence files (859,747,083 bytes) were
copied and SHA-256 verified before cleanup of the merged worktree.

### Step 7b — complete source editing and whole-slide review (released)

Visible excerpts opened their full original text, but entirely omitted rows,
cards and blocks had no direct editing entry point. This round adds an on-demand
source panel for all nine block kinds and all six speaker-notes fields. It uses
normal CSS text sizes, raw ordinal identity and explicit Save/Cancel. The closed
panel constructs no source form fields. Read-only users receive the same complete
content as selectable text, without editable controls or Save.

The form preserves exact whitespace, embedded newlines, explicit empty values,
absent optional fields and ragged arrays. Notes lists alone support add/remove;
block structure and provenance remain under their existing dedicated actions.
Numeric inputs use finite decimal/exponent syntax and reject nonzero underflow;
duration remains an integer from 10 to 900. Existing schema and 128 KiB guards
remain authoritative. Invalid, stale or over-budget saves retain the whole draft;
a no-op does not persist, and a successful Save is one undoable edit. Inline text
editing also stops trimming or clipping values below the schema limits.

Manual semantic changes to source claims retain refs, hashes and prior warnings,
change their source certainty to synthesis, and display a verification notice.
An existing field warning is never replaced. Changes needing a page-level notice
reuse the generic `manual:source-review` marker without a positional claim key.
If the bounded warning list cannot retain the notice, the save is rejected rather
than evicting an earlier reason. Editing already-unverified synthesis does not
promote its certainty. Notes, accessibility text and presentation-only moves do
not undergo evidence reconciliation.

The old debounced opening-hook and joined talking-point editors are removed.
Studio Notes shows all authored fields and opens the explicit script editor;
derived delivery overflow/caveats and chart data remain separately accessible.
The independent brand-accent debounce remains intact.

AI script expansion still proposes a complete slide. Its initial view compares
both complete raw scripts, with every non-note change and final verification
metadata inspectable alongside either view. The generic manual-review marker is
retained before displaying After. Accept applies that same reviewed slide and
Q&A result; warning/Q&A capacity conflicts disable Accept while retaining review
and Discard. Saving failures retain the proposal. This does not redesign the
legacy policy for merging unrelated specific AI warnings.

Local lint, full typecheck, 1,482 unit tests in 123 files and 53 CI/release script
tests passed. The first build and actual installed-package consumer passed,
including lazy source-panel loading, saving/reopening and Chinese PDF delivery.
The consumer's first attempt used an English button label in the explicitly
Chinese example; the retained screenshot/trace identified the test selector,
which was corrected without changing the product, assertions or timeouts.

Browser inspection then found stale validation messages after correcting an
input or removing a note row. User draft changes now clear the previous errors;
the next explicit Save still validates the complete draft. Final lint and all
1,482 unit tests passed again after that fix. The final build and complete
installed-package consumer also passed.

A later 320x640 visual check reproduced a zero-height script comparison when
switching from an open Notes drawer to Full script. Entering Full script now
closes that drawer; Notes, Q&A and the N shortcut explicitly return to Slide view
and open the requested drawer without changing the proposal or Before/After
selection. Its regression checks the actual clipped viewport and scrollable
After tail, rather than only the presence of the comparison DOM. The measured
320x640 comparison viewport recovered from zero to 173px. Full lint, full
typecheck, build and 122 affected tests passed after this final product fix.
Final E2E typecheck and lint also passed after the collaboration test correction.

Forty-seven browser executions passed: eight complete-source, two script-editor,
two read-only, four proposal, one paired live-client and thirty existing Pitch
regressions. Twelve unaffected source/script/viewer executions retain their
earlier frozen-build evidence; the final build reran the four proposal cases,
real collaboration and all thirty existing regressions. Three additional visual
capture journeys checked the normal desktop source panel, initial/returned script
view and mobile capacity-error footer. Chromium and WebKit cover 320x640,
390x844 and desktop paths; the paired collaboration journey uses both engines
against the real local Worker/D1 and independently decodes its synced Loro
checkpoint. Offline source saves likewise decode actual persisted draft snapshots.

Final build index SHA-256 is
`043d9e65f9a4a6948f7e21254b5c772084c95187ac8dfa5cd6c6b5af37b9440f`.
All 547 non-Markdown source inputs and 132 built files were checked without drift
at the final browser boundary. Owned preview/Worker services exited. New specs
assert no uncaught page errors; this is not a uniform console/network assertion
for the legacy specs. Offline legacy teardown produced background requests to an
unavailable local API. Fonts and AI output use controlled responses, except that
the paired flow uses real local authentication, sharing and persistence.

Earlier screenshots, traces and failures remain retained. Harness corrections
include selecting the intended raw page after reopening, awaiting the actual
Redo checkpoint before reload, matching viewer bootstrap metadata and localized
controls, reading a clean collaborator's synced checkpoint instead of a dirty
draft, and updating the legacy keyboard-sort announcement to the current ordinal
ID. The legacy batch passed 28 initially; the two corrected announcement cases
then passed on both engines. Assertions and timeouts were not weakened.

The hosted app remounts a separate viewer when access changes; this is not
evidence that an unsaved panel survives a live membership downgrade in that host.
Controlled SSE does not establish real-provider content quality. The final
view-state fix passed installed-package validation again in PR CI.

PR [#266](https://github.com/Xiejiayun/loomind/pull/266) passed all PR checks and
merged as `281041527d947ce36b7c272b78e36d5dccb1e009`. Production run
[48895141537](https://github.com/Xiejiayun/loomind/actions/runs/48895141537) passed
reusable CI, recovery capture, schema and HTTP/API checks, and exact version
confirmation. No migrations were pending. Worker
`2728323e-9c37-4311-8986-904fc5dff3dc` received all traffic with the full merge SHA
on the first observation. A fresh production reload passed Pitch entry, complete
source/card reading, all six authored script fields, cancelling both panels,
overview focus return, Present Notes and return to the same raw Studio page on
the existing Monet deck. No document edits or AI submissions were made. The
7,308 evidence files (980,994,637 bytes), including the frozen 7b bundle, were
copied and SHA-256 verified before cleanup of the merged worktree.

### Step 8 — readable content and mobile access (in progress)

The conservative fitting contract removes clipping, but the dense synthetic cards
and comparison rows can display repeated short prefixes while leaving unused
line space. This remains a content-quality gap, not final visual acceptance.
Evaluate text allocation, calibrated widths and explicit content splitting after
the chart and complete-source editor work. Keep meaningful distinctions visible
without inventing summaries, dropping source or loosening overflow checks. Reuse
the immutable fixtures and compare browser/native output and opening performance.

Portrait mobile also scales a 15pt slide body to roughly 4.5 CSS px at 320px and
5.6px at 390px. A fully bounded slide is not a comfortable reading/editing flow;
provide accessible detail/zoom or another deliberate mobile reading surface with
usable controls. The 320px Studio bottom action group keeps its individual buttons
in a nowrap row inside clipped ancestors, hiding the trailing Research Gap action.
Fix that toolbar defect and verify its actual controls, not only stage bounds.

Split this work into a mobile reading/actions PR and a shared text-fitting/caption
PR, each from the preceding deployed main. Reuse 7b's normal-size complete-content
surface and add direct read-only access from Present using the original raw slide
position, including hidden/repeated-ID pages.

Two native defects remain confirmed: the long unbroken W/M card fixture leaves
an ellipsis alone on its final line, and the ordinary 128-character C00 chart
caption crosses the card's lower border. Existing strict shape/chart checks do
not close those findings. Keep their source fixtures unchanged and inspect actual
PowerPoint lines/captions after the fix; preserve the proven native right inset.
Sweep representative normal and maximum legal content across all 13 archetypes
and nine block kinds, and fix reproduced failures without weakening the bounds.

The original density fixture deliberately repeats card bodies and several table
columns. It remains a geometry fixture, not evidence that differing statements
were lost. Add a separate common-prefix/distinct-suffix fixture when measuring
useful text allocation; do not invent summaries or alter the original evidence.

#### Step 8a — mobile actions and complete Present reading

Present now opens the same lazy complete-source surface in read-only mode. It
captures the current raw slide position before delivery fitting, retains that
snapshot while open and reports a change to that raw slide or its source. Identical
refreshed snapshots and changes to other pages do not report a changed page;
the stricter edit/save identity guard remains unchanged. Closing
returns focus to its trigger without changing the slide, presentation mode or
timer state. Source body text uses the normal 14px reading size, including
content omitted from the scaled stage. The Present entry never offers Save.

Studio keeps Notes and Q&A directly available on narrow screens and places Jump
to topic and Research gap in a modal More actions popover beside the navigation
row. Footer actions have 44px minimum targets. The popover owns its keyboard scope
and returns focus to visible Notes if resizing has hidden its mobile trigger.
The reader, its lazy loading dialog and the modal action popover explicitly
declare modal semantics. During an AI proposal, mobile hides redundant top
controls to preserve comparison reading height while keeping Exit available.
Desktop retains its direct secondary actions.

Full lint, typecheck, build, 1,493 unit tests in 123 files, and 53 CI/release
script tests passed. An earlier full unit run hit one unchanged Worker history
test timeout while build/typecheck ran concurrently; the isolated full rerun
passed without changing the test or timeout. Actual SDK tarballs were installed
outside the workspace, built and checked in Chromium, including the Present
reader, read-only controls and focus return.

Browser acceptance covers 26 distinct Chromium/WebKit cases across frozen
candidates: 19 unaffected inherited cases and seven affected final-build cases,
not one clean 26-case execution. It covers English, German and Chinese at
320x640, 390x844 and desktop sizes, complete raw values, hidden pages and repeated
IDs, selection/wrapping, keyboard scope, focus, timer state, proposal reading,
and source/whole-document and persisted binary equality in the owner journey.
Localized viewers additionally observe current-map writes; that observation is
not a substitute for persisted-data equality. Footers measure 104px with fully
visible 44px targets. Source text is at least 14 CSS px. The actual mobile script
comparison area measures 281px at 320px and 525px at 390px.

The final viewer fixtures use a real local HTTP service for 200/304 conditional
polling. Revision 2 replaces the snapshot with equivalent content, revision 3
changes another page, and revision 4 changes the current raw page. Only the last
change produces a notice; the open panel retains its exact original values and
reopening reads the new values. The test correlates each fresh conditional
response with its server request number, ETag and wire status 304 because WebKit
reports the revalidated response as 200. It does not substitute a 200 response
for a 304. Browser fixtures and AI responses remain controlled and synthetic.

Earlier failed logs, screenshots and traces are retained. Harness corrections
include genuine owner Loro checkpoints, actual app theme/sidebar readiness,
viewport-fixed clipping geometry, unchanged timer assertions awaiting React
paint, current raw-ordinal DnD announcements, and waiting for the real 240ms stage
entrance animation before measuring focus stability. The original size, scroll,
source-preservation and timeout requirements remain intact.

The final build index SHA-256 is
`715816cf0588790d9b50113c2dc191c73cc4b9cee35e40922c6ed93c8db3ca91`.
Browser evidence distinguishes inherited candidates from final reader reruns;
the 549 source inputs and 132 built files are bound to the final test freeze.
All 48 accepted screenshots were individually reviewed (28 inherited footer and
proposal images, 20 final reader images). Final source/build inventories have no
drift, and the owned preview/HTTP fixture processes have exited.

These changes address access to complete content and footer reachability; the
shared fitting, caption and native line defects listed above remain in Step 8b.

PR [#267](https://github.com/Xiejiayun/loomind/pull/267) passed all checks,
including installed SDK verification, and merged as
`ee3820658c3e5b5474730b3b2661239805803bb4`. Production run
[48905996925](https://github.com/Xiejiayun/loomind/actions/runs/48905996925)
passed reusable CI, recovery capture, schema, HTTP/API and exact version checks.
No migrations were pending. Worker `0c273f65-5541-4ec7-9a72-67677d495d51`
received sole 100% traffic with the full merge SHA on the first observation.
A fresh production Monet reload passed Pitch entry, read-only Present source,
all four original cards and the authored script fields, 14px body text, no false
change notice, close focus, continued running time, paused-time preservation and
return to Studio on the same raw page. No document edits or AI submissions were
made. All 11,752 evidence files (1,274,678,723 bytes), including frozen web and core
builds, were copied and SHA-256 verified before cleanup of the merged worktree.

#### Step 8b — shared text lines and media captions: implementation and validation

This step starts from deployed Step 8a, `ee3820658c3e5b5474730b3b2661239805803bb4`.
Headers are now fitted once from their original text, and a single-line card
title returns its unused second line to the body. Browser and PPTX share explicit
grapheme-safe display lines, preventing native wrapping from adding an
ellipsis-only last line. Chart and captioned-equation annotations use shared
media, caption, sample-note and evidence rectangles. The original C00 caption
fits in three lines at 12pt, retaining its original chart data.

Semantic text and display lines remain separate. NFC affects measurement only;
inline editing still receives full raw values. IDs, references, source hashes and
raw block positions, including repeated IDs, are preserved. Excerpts retain raw
blocks in notes within the existing 2,400-character capacity and truncation
notice; the complete source reader/editor and backup remain available. Font
floors, the native 2pt right reserve and immutable historical fixtures remain.

The first candidate passed full lint, typecheck, build, 1,509 unit tests in 124
files and the installed SDK consumer. Actual Office inspection confirms the
original C00 caption fits in three lines at 12pt and the W/M fixture matches the
shared lines without a standalone ellipsis. That fixture still fails the strict
table geometry check: independently rounded row positions and heights accumulate
a 0.6pt offset by the last row. Frozen old and candidate table XML have identical
grid geometry, establishing an existing defect. Final table rows and columns use
contiguous rounded pixel/inch edges. Actual Office inspection measured 0.024011pt
last-row error and exact expected lines in all 16 cells, with the original 0.5pt
acceptance tolerance unchanged.

The first browser batch passed 19 of 22 cases. The maximum subtree fixture exposed
an incorrect parity assumption in the new test: Present and PPTX deliberately add
the existing stale-source warning, which reduces footer width. Preserve the raw
fixture and check the exact guarded delivery layout. One WebKit matrix exhausted
its 120-second budget. Its 182 keyboard operations took 4.94 seconds in total;
the 105.9-second first-to-last navigation span does not measure keyboard cost.
Sequential navigation alone did not resolve the timeout. The trace contains
9,187 static Playwright assertion steps, so measured numeric/text checks now use
synchronous Node assertions with every condition, font floor and 0.75px tolerance
preserved. That change alone did not resolve the timeout. The trace then localized
the growing delay to repeatedly writing the accumulated measurements: after the
JSON passed roughly 1 MiB, the write interval rose from 5–21ms to 2.15–9.56s.
Each page now saves its full measurements before assertions and the final run
writes the aggregate once. UI locator waits, screenshots and the 120-second
timeout remain unchanged. This is test instrumentation work, not evidence of
product performance improvement.
Earlier logs, traces, screenshots and unguarded expectation files remain retained.

A release review reproduced a short-media boundary: the native equation's old
minimum frame height extended into the shared caption region. Its frame/text
are now bounded and centered. Media allocation yields space to a fitting short
caption and evidence; native hero evidence/cues use contrasting annotation ink.
Actual browser glyph checks also exposed a light-card color error and an inherited
map-node top margin. Both are fixed. Captioned equations choose 12–20px vertical
padding with a 48px media budget preference; the long evidence/cue hero has 49px
media. This short-hero adjustment preserves the already shared ordinary-equation
and C00 geometry. This is not a
guarantee that every legal formula fits every card.

Candidate 5 passed full lint, typecheck, build, 1,523 tests in 124 files and the
actual SDK tarball consumer installed outside the workspace. Its web index SHA256
is `439ab52d56a1940c2c0ac2abc5abead63365737a3376476c704119b6a4892d4e`.
Text browser acceptance covers 24 distinct cases across frozen runs: 16 unaffected
Candidate 1 cases and eight affected Candidate 5 cases, with 36 inherited and
128 final Studio/Present observations. This is not one clean 24-case execution.
The final short-hero subset includes actual KaTeX glyph bounds, contrast, full
source tails and backup equality in Chromium and WebKit.

The final legacy run passed all 35 eligible cases: 12 density, 21 chart and two
mobile complete-reader cases; 23 existing chart-scope skips remain unchanged.
An initial density run failed its compositor guard during a possible entrance
animation window. A diagnostic did not reproduce the failing opacity and is not
acceptance evidence. The measurement helper now waits for existing font/animation
settling before applying every original assertion. Scoped lint and web-test
typecheck passed; product bytes, thresholds and timeouts did not change. The
formal rerun had no failures or retries. Its receipt rechecks 553 source files,
132 web build files and 112 compiled core files with no drift; all browser and
preview processes have exited.

Completed Office acceptance covers both themes' short-hero, W/M and original C00
fixtures: six decks/14 pages, strict geometry and all 14 individually reviewed
PNGs passed. Source/copy hashes remained unchanged and owned processes exited
normally. Hero equation/annotation contrast passed; a separate inherited
layout/master check found no intersections with 30 targets.

Four additional normal/maximum matrices (52 pages) completed actual Office
inspection without a new shared-layout failure, unresolved item or API/COM error.
The broader strict reports retain 158 failed assertions on older native surfaces;
they have not been waived. Editorial failures match the deployed 8a text/style/
geometry. Midnight comparisons retain its font-dependent line differences and do
not claim an old Midnight Office rendering. Independent inspection of all 52 PNGs
found 30 without a visible issue, 16 with existing layout/readability issues,
four with the known literal-LaTeX delivery gap and two with the KPI priority
issue below. These matrices are not a blanket visual pass.

Six additional fixed decks (seven pages) passed strict checks for long captions,
card title space, distinguishing suffixes, grapheme/author-line preservation and
raw headers. Actual Office inspection exposed a Georgia/NFD diacritic-placement
problem in the two raw-header fixtures; a separate actual 8a PPTX rendering
reproduces the same problem. It remains a native glyph-compatibility follow-up.
Four additional theme/suffix decks are recorded as not run.

The focused four-page native chart check passed bar, column, line and doughnut
data, axes, series and the intentional empty-label policy. The two themes' final
chart export geometry is identical, so it used the complete Editorial export.
This dense fixture has zero nonempty and 16 intentionally empty data labels; it
does not establish nonempty label bounds. Supplementary native checks and final
CI/release status are recorded separately with the PR.

The completed text/matrix/density-chart native aggregate covers 17 decks/77 pages,
1,115 text ranges and 1,596 lines, including 588 shared slots, 138 table cells and
10 equation regions. All shared contracts passed. Thirteen decks passed the full
strict check; the four matrices retain their 158 failures. All source/copy hashes
remained unchanged, every owned process exited normally and no lock remained.
The separate one-page 8a NFD diagnostic is not counted as candidate acceptance.

#### Step 8c — remaining reproduced layout and entry issues (pending)

Frozen old browser evidence confirms that a hero image plus multiple metadata
blocks can assign the same region to both blocks, hiding earlier text behind the
later opaque card. The maximum legal quote fixture also clips the quotation at
both vertical card edges. An equation with a sample note but no caption is valid
source data and remains visible in the complete-source panel, yet its note is
omitted from the stage and native export. Preserve the fixed fixtures and verify
shared delivery geometry and original-source retention when addressing these.

Actual Office matrix review also reproduces an image caption whose second line
crosses its card's bottom edge and vertical High/Low impact labels split into
short fragments. Editorial normal/max comparisons confirm unchanged 8a text,
styles and geometry, including the image's parent card. The normal matrix's
strict report additionally flags inherited timeline, quadrant and decorative
quote text-shape bounds. The maximum matrix also shows a timeline title overlapping
its description, a subtree caption crossing the footer and clipping at the canvas
edge, and a callout's third line crossing its card bottom. Their Editorial text,
styles and geometry also match 8a. Preserve those failures and distinguish visible
clipping from shape-bound overruns when fixing their allocation; passing the new
shared text slots does not establish that these older native surfaces are correct.

Maximum-content KPI cards also expose an information-priority gap: their short
primary values are omitted because the allocated metric height is 35px while the
minimum line needs 37px, even as secondary prose remains visible. This is an
existing disclosed omission, not source loss: values, units and sample context
remain in notes and the complete source, with an excerpt/capacity cue. Reserve
room for the complete primary metric before secondary text; do not shorten a
number into a misleading prefix or reduce the font floor.

Actual Office review of the short equation fixtures also confirms that PPTX still
displays editable raw LaTeX (`E = mc^2`), whereas the browser renders its superscript
with KaTeX. The shared-media checks establish intact source and bounded glyphs,
not matching mathematical typesetting. Add a separate equation-delivery step that
renders the mathematics faithfully while retaining the original LaTeX for editing
and provenance; include a fraction or multiline expression before choosing the
export representation.

The existing-map/no-cache startup window still needs a successful delayed real
checkpoint reproduction; the earlier missing-checkpoint mock is not evidence of
that healthy hydration race. Separately, localized readiness controls coexist
with Chinese/English-only footer and native warning labels. Localize UI labels
without rewriting persisted verification reasons or their identities.

### Step 9 — integrated production acceptance (pending)

Repeat the critical Pitch entry, edit, presentation and export paths on the final
deployed main, review remaining defects against the audit, and record the precise
validation scope. Local synthetic tests do not establish every real AI provider's
content quality or universal visual perfection.
