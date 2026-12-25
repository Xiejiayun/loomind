<p align="center">
  <img src="apps/web/public/favicon.svg" width="84" height="84" alt="Loomind Logo" />
</p>

<h1 align="center">Loomind</h1>

<p align="center">
  <strong>Modern Mind Mapping & Presentation Workbench — Weave scattered ideas into clear structure.</strong>
</p>

<p align="center">
  9 Professional Structures · 18 Starter Templates · 15 Palettes & Hand-Drawn Sketch Mode · AI Co-Creation · Loro CRDT Live Sync & Version History · Fullscreen Outliner · Pitch Mode · <code>.xmind</code> / Vector PDF / PPTX I/O
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/CRDT-Loro-7C3AED" alt="Loro CRDT" />
  <img src="https://img.shields.io/badge/Deploy-Cloudflare_Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
</p>

---

## Local Agent & Human Review · 本地决策审阅

Let a local MCP agent create drafts and propose changes. Compare the current and proposed maps, inspect sources, accept individual operations, recover a previous version and export a consistent decision pack. No Loomind account, hosted model or Worker is needed. **Existing maps are review-first by default**; legacy direct edits now require explicit direct mode and `baseVersion`.

```sh
pnpm install --frozen-lockfile
node apps/web/scripts/build-local-agent.mjs
node dist/loomind-agent/loomind-mcp.mjs config --dir .loomind-maps
node dist/loomind-agent/loomind-mcp.mjs review --dir .loomind-maps
```

`config` prints a ready-to-copy stdio entry; it doesn't modify your client. Run `review` yourself in a separate terminal. **Keep its private URL out of the chat.** MCP Apps hosts can show an interactive read-only map inline; other clients get text and a temporary local preview. Only the private page has decision controls.

[本地 Agent 接入与审阅指南 · Setup, example prompts, permissions and migration](docs/LOCAL_AGENT_REVIEW.md)

## Features

### 9 Professional Structures, Mixed Layouts & 18 Starter Templates

**Team templates:** On a workspace’s map list, its owner or editors can save a workspace map’s last cloud revision as a team template. Open the workspace from the sidebar to see its templates and create independent copies in the same workspace. Creating a copy starts a new map and revision history in the same workspace; editing or deleting the source, template, or copy does not change the others. Image blocks are copied too. Workspace viewers can see the catalog but cannot publish, remove, or create copies. Each workspace can hold 50 templates.
Switch layout structures per branch on a single canvas to fit every stage from brainstorming to executive presentation:
- **Mind Map** (Balanced / One-Sided)
- **Logic Chart** · **Org Chart** · **Brace Map**
- **Timeline** · **Fishbone Diagram** · **Matrix**
- **Tree Table** · **Indented List**
- **18 starter templates in `@loomind/core`** spanning all 9 structures. Browse map previews or search by name, subject, style or palette. Blank Organic Map (the sandbox default), Weekend Field Notes, A Night of Stargazing and Neighborhood Poster Workshop create editable topics in the current interface language. Switching languages leaves existing topics unchanged. The SDK exposes `TEMPLATES` and `getTemplate()`.
- **Focused web creation (`/app`)**: Start directly from the workspace home composer by entering an AI prompt, pasting a Markdown/indented outline, or leaving the prompt empty and choosing **Create blank map** (which starts with one editable center topic in the selected space using the default organic layout, without sample branches or AI). Legacy `/app/create` links redirect to `/app`.

### Keyboard-First Canvas, Trackpad Gestures & Accessibility
- **Structure-aware arrow-key navigation** (`↑ ↓ ← →`) across all 9 layouts with automatic viewport pan-to-reveal.
- **Full clipboard & outline paste**: Copy (`Ctrl+C`), Cut (`Ctrl+X`), Paste (`Ctrl+V`), Duplicate (`Ctrl+D`), plus direct paste of multi-line indented text or Markdown checklists into nested subtrees.
- **Create from Outline**: Paste headings, bullets, numbered lists or indented plain text in the workspace. Equal indentation makes siblings regardless of the starting margin; indent further to create children. Preview the hierarchy before creating the map.
- **Native trackpad & touch gestures**: Two-finger scroll pans the canvas (`Shift+Wheel` pans horizontally), `Ctrl/Cmd+Wheel` or pinch zooms smoothly around the cursor, touch two-finger pinch-zooms + pans, and `Ctrl+= / - / 0 / 1` handle preset zoom & fit-to-view.
- **Structure-aware drag-and-drop**: Drag a branch onto empty canvas to move it with its children and connectors, keeping the same parent. Drop on a highlighted topic to make it the new parent, or on its insertion indicator to reorder. `Alt+Drag` moves without reparenting even over another topic. To disconnect just the parent link, right-click the branch and choose **Convert to Floating Topic**.
- **Global Find & Replace** (`Ctrl+F` / `Ctrl+H`) across titles, subtitles, notes, and labels with rich-text mark preservation and canvas match highlighting.
- **Semantic ARIA accessibility** (`role="tree"` / `treeitem`, `aria-expanded`, `aria-level`, and polite screen-reader live announcements).

### Curated Themes, Rich Media & Hand-Drawn Sketch Style
- **Theme studio**: Open it from the toolbar, **More actions** on small screens, or **Format → Canvas**. Preview seven distinct styles on your map, compare with **Original**, and mix a skeleton with any palette, canvas color and branch colors. A star saves the mix on this device (up to 24 favorites), not the map or its artwork choices. The format panel also offers six quick presets; `Ctrl/Cmd+K` finds all seven.
- **Apply once, undo once**: Changing a preset replaces theme-level overrides but preserves the map structure, content and per-topic styles. Edits stay in preview until you apply. By default only the current sheet changes. **Apply to all sheets** shares the theme, not individual artwork choices.
- **Soft Illustration, 1,133 vector illustrations**: **My Year in Moments**, **Weekend Field Notes** and **A Night of Stargazing** share 36 original drawings and 1,097 selected [Microsoft Fluent Emoji Flat](https://github.com/microsoft/fluentui-emoji) vectors. Switching an existing map to Soft Illustration matches the center and main branches locally by subject, not by branch position or palette. The matcher also considers subtitles, labels, child topics and optional hints from the original AI response. Unmatched branches get neutral stationery. No image search service is needed.
- **Choose artwork**: Tap an illustration on the canvas, even while a map is being generated, or open **Format → Artwork** to restore a hidden illustration. Pick a topic in the preview or from the list. Related drawings appear first. Browse nine categories or search by name, keyword or emoji in ten languages using [Emojibase](https://github.com/milesj/emojibase) data. Pick an illustration, choose **No art** or return to **Auto**, then **Apply theme**. Existing images and stickers take priority. Turn off **Show theme illustrations** to hide all decorative art without losing your choices. SVG, PNG and PDF exports include the art without adding images to `doc.assets`.
- **Loading artwork**: The web app fetches the vector library only for illustrated maps, illustrated previews or the artwork picker. If the library is unavailable, keep editing the text or download a full backup. Choose **Retry** when the connection returns. Pitch and visual exports wait for the drawings so they don't silently disappear from the output. The SDK bundles the library and needs no network request for it.
- **15 color palettes**: Workspace (light/dark adaptive), Rainbow, Aurora, Warm Paper, Midnight Neon, Obsidian Gold, Minimal Ink, Prism Vibrant, Forest Calm, Sunset Coral, Blueprint, Apricot Paper, Alpine Mist, Deep Space and Cobalt Pop.
- **Rough.js hand-drawn mode**, 8 distinct topic shapes, boundaries, summaries, relationship arrows, rich-text editing (TipTap), **KaTeX math equations**, and aspect-ratio-preserving **WebP image compression** for pasted and uploaded images.
- Dark-mode adaptive chrome and an interactive **Minimap** viewport navigator.

### AI Co-Creation
- **Signed-in Pro AI** runs a fresh web search on web-grounded generation turns (GPT Responses API `web_search_preview` with `tool_choice: "required"`). Pre-generation clarification cards and outline previews return immediately without burning a web search before the user confirms; when the user supplies their own source materials in `Sources Only` mode (or runs Pitch in `map_only` / `with_sources` mode), public web search is skipped unless Deep Research (`researchMode: "deep"`) or opt-in gap research is explicitly enabled. Deep Research runs planned search angles independently in parallel and tracks per-angle coverage. When a Grok gateway is also configured (`PRO_CRITIC_MODEL=grok-4.7` or `PRO_MEDIA_SEARCH_MODEL`), it launches Grok image search (`web_search` with `enable_image_search: true`) and live X post search (`x_search` on deep research, critique, and diverge passes) in parallel: primary web search unblocks generation immediately so the mind-map skeleton and content stream onto the canvas right away, and verified HTTPS images (with source URL and alt caption metadata) are incrementally attached to matching nodes as soon as Grok completes (gracefully skipping imagery if Grok times out or errors; set `PRO_IMAGE_SEARCH_REQUIRED=true` to block generation on Grok instead). The Worker verifies completed primary search tool calls before generating; a failed primary search stops generation and refunds the reserved Loomind allowance.
- **Multi-Model Pro setup** requires only `PRO_LLM_BASE_URL` and `PRO_LLM_API_KEY` (zero Azure or Tavily keys required). Optionally configure `PRO_ROUTER_MODEL` + `PRO_ROUTER_BASE_URL` / `PRO_ROUTER_API_KEY` (e.g. `gemini-4-neon`) for ultra-fast Stage 1 intent routing and `PRO_CRITIC_MODEL` + `PRO_CRITIC_BASE_URL` / `PRO_CRITIC_API_KEY` (e.g. `grok-4.7`) for Multi-Model Council, progressive image search, and live X search. See [docs/MULTI_MODEL_SETUP.md](docs/MULTI_MODEL_SETUP.md). For local Pro development, put development credentials in `apps/web/.dev.vars` and run `pnpm --filter @mindmap/web run dev:pro`.
- **Search billing** follows the configured model gateway's terms. Production and local Pro enable `PRO_WEB_SEARCH_REQUIRED=true`; Grok media search defaults to non-blocking progressive enhancement (`PRO_IMAGE_SEARCH_REQUIRED=false`).
- **Focused map creation**: Start with a prompt, paste an outline, or create a blank map. The separate pasted-text and webpage attachment importers have been removed; notes, links and citations already saved in maps remain intact. AI web search is unchanged.
- **Content and language**: The AI follows explicit language and count requests. Otherwise it writes in the language of the question and lets the material determine the branches and depth. Node shortcuts without a written question keep the topic's language; changing the interface language does not change generated content. Canvas size and request limits still apply.
- **No automatic demo content**: Without a configured provider, generation reports unavailable. To exercise a fixed, labeled fixture, explicitly set `AI_ALLOW_MOCK=true` in a local Worker environment or pass `demo: true` to the standalone AI helpers.
- **Editing with AI Chat**: Open the sidebar with `⌘J` / `Ctrl+J`. After the first map is drawn, ask a question or describe a change: Chat uses the current canvas (including manual edits) and recent turns without redrawing unrelated branches. On a bilateral mind map, including an imported XMind workbook, ask Chat to balance the main branches or sort them by name on each side. The branches move with their children, and one undo restores the previous arrangement. Right-click a topic to focus the conversation, or choose **Topic actions** to expand, make tasks, summarize, annotate, group, or restyle it. Use **Regenerate entire map…** and confirm only when you want to replace the branches.

### Loro CRDT Live Sync, Cloud Version History & Workspace Sharing
- **Collaboration**: The editor uses a Loro movable-tree CRDT, `BroadcastChannel`, and an HTTP delta log in D1 (`/api/mindmaps/:id/collab`). It shows other editors’ selections.
- **Cloud Version History**: Automatically snapshots up to 20 cloud revisions per mindmap (`mindmap_revisions`) with live SVG thumbnail previews, JSON download, and non-destructive one-click restore.
- **A reopened AI map shows only its prompt**: The editor checks whether an old creation draft exactly matches the first cloud revision before opening the newer map. If **Conflict** remains, export the local JSON backup and preview the latest revision in **History**. Choose **Open cloud version…** only if it contains the branches you want; **Keep local version & sync** would upload the canvas you currently see.
- **Photos in live sessions**: New editing histories store one CRDT entry per image so uploading a photo does not retransmit older ones or replace another editor’s independently added image. Existing single-dictionary histories keep their original encoding. Reload older editor tabs before collaborating; the saved document JSON is unchanged.
- **Concurrent editing and reconnect**: Editors share a persisted Loro history rather than creating independent trees from the same JSON. An editor can merge a newer saved checkpoint with unsaved edits after disconnecting or missing deltas. A legacy JSON-only save starts a new history; incompatible unsaved drafts are kept locally for explicit recovery.
- **Recent previews**: The thumbnail uses the same local draft as the editor, including unsynced branches. Once a recovered draft is saved or synced, its old copy is kept for recovery but no longer takes precedence over the new version.
- **Collaboration transport limits**: One edit frame can carry 1.5 MiB of base64 (1,152 KiB of binary data). Each pull returns an ordered prefix of up to 100 frames and 1.5 MiB of encoded updates. D1 retains the newest 200 frames or 37.5 MiB of encoded updates per map, whichever fills first. This log is not a backup; a successful upload does not prove that another editor has applied an edit.
- **Member invitations**: Invite a Google account to a workspace or a single mind map as a viewer or editor. Invitation links expire after 7 days; revoking an invitation prevents new joins, not access already granted to a member.
- **Public read-only links**: Off by default. From **Share → Enable read-only link**, the map owner can share all sheets, notes and referenced images with anyone who has the link, without sign-in. Anonymous readers cannot access history, member details or AI chat. Both anonymous and invited viewers refresh the latest saved revision every five seconds while the page is visible; this is not a live keystroke feed. Revocation blocks further public reads without changing member access. It cannot recall copies already viewed or downloaded.
- **Reviewing a photo-heavy map**: Readers get the same saved photos and source notes whether the cloud snapshot fits in one row or several. Comments remain member-only; revoking the public link does not revoke a member's invitation or delete the discussion.
- **Node comments**: Select a saved topic and open **Node comments** to start a discussion. Map members can read it; the owner and editors can reply, resolve or reopen it. Viewers can post and reply only if the map owner enables **Allow viewers to comment**; this does not grant map editing. Members see each author's account email. Refresh the dialog to see others' replies. Discussions follow node IDs through renames and remain labeled after node deletion. File exports and map revision restores do not include or modify these separate records; deleting the map removes them.
- **Workspace sidebar**: Click a workspace name or arrow to show or hide its maps without leaving the current page. Select a map to open its editor. On wide screens, the sidebar stays open unless you collapse it; on narrow screens, selecting a map closes the drawer. **Personal** holds your unfiled maps; **Shared**, directly below it by default, holds incoming maps and the workspaces you’ve joined. Drag a workspace row up or down to move it with its contents (on a touchscreen, hold then drag; with a row focused, use `Alt+↑` or `Alt+↓`). You can also reorder joined workspaces within **Shared**. The order is saved automatically for your account across devices. Global search still finds maps across workspaces.
- **Account settings**: Select your account at the bottom of the sidebar to change the language or appearance (System, Light, or Dark), check **Plan & Usage**, manage **MCP / Agent** integrations, open the optional **Local task journal** for this device, or sign out. **Search**, **New**, and **Notifications** stay at the top of the sidebar. Find **Trash** at the end of **Maps**.

### Pitch Mode 2.0 & Fullscreen Outliner
- **Pitch Mode**: Automatically compiles your mind map into polished presentation slides with speaker notes and exports directly to **`.pptx`**.
- **Living map**: Choose **Present from map** to open a branch, explore its linked topics and jump to a slide. A shared slide appears once under each linked branch. Click the breadcrumb or press `M` to revisit the branch you chose; `Esc` returns to the same slide. Hidden slides and unrelated topics stay out of this view.
- **Deep dive**: Click a metric, claim, chart or footnote in Present (or use the magnifier) to inspect the underlying data, explicitly linked excerpts and supporting or opposing topics. Open a source to read its passage. Missing or changed evidence is flagged; the panel never reads speaker notes or calls AI.
- **Pitch Director**: Preview a 3-, 10- or 30-minute route, reveal a lesson step by step, or explore freely. Optionally ask AI for ordering and private speaking cues tailored to the audience. **2 minutes left** shortens only the remaining route; key conclusions and caveats can exceed the time target. Nothing rewrites the source deck.
- **Pitch Copilot**: Open the private presenter window during playback and share **only the presentation window**. The separate console provides pacing, notes, a suggested next branch, prepared Q&A and meeting drafts. Prepare questions beforehand with the studio’s AI red-team action. Copilot reuses the loaded editor styles and works offline without a live AI call. If pop-ups are blocked, allow them and retry; ordinary Notes (N) are not private.
- **Decision memory**: After presenting, stop sharing and open **Decision memory** in Studio. Review private drafts or add entries, select what to share, and apply once to create a dated map branch with decisions, objections, evidence gaps and tasks (owner and due date). Undo restores the original map. Unselected drafts are discarded on exiting Pitch. The comparison starts after the approved entries are added, even for automatically generated decks. Reopen this panel to present later changes first without editing the deck.
- **Dual-View Sync**: Switch seamlessly between the infinite canvas, docked outline sidebar (`⌘O`), and fullscreen Outliner, complete with Zen focus mode, Markdown note cards, and task filtering.

### Lossless Import & Export
- **Import a map**: In an editable map, choose **Import → Choose file** for an XMind workbook, Loomind JSON backup, Markdown outline or OPML outline. Confirming replaces all sheets in the current map. To keep an existing map, create a blank map first.
- **Loomind full backup (`.loomind.json`)**: In **Export**, save a complete editable copy with every sheet, image, equation and text style. Restore it (or an existing map/revision JSON download) with **Import**. No cloud connection is required once the editor is loaded.
- **`.xmind`**: Imports modern `content.json` workbooks as editable maps. Each sheet keeps its own canvas color, branch palette, and supported topic fonts, sizes, fills, outlines and connectors. Clockwise maps preserve reading order; an explicit right-side count takes precedence over automatic balancing. Unavailable fonts use local fallbacks, and hand-drawn lines and hatching are approximations, not pixel-exact copies. The codec also exchanges notes, tasks, summaries, floating topics, relationships, embedded images, rich titles and equation source. Use a Loomind backup for full fidelity; editing and resaving in Xmind desktop is not guaranteed lossless.
- **Markdown / OPML 2.0**: Bi-directional conversion preserving hierarchy, multi-root OPML documents, notes, and task states.
- **Pure Vector SVG / Vector PDF / PNG / PPTX**: Native `<text>/<tspan>` SVG serialization with zero `foreignObject` distortion.

---

## Architecture

Loomind is organized as a **pnpm Monorepo**:

```text
loomind/
├── apps/
│   └── web/              # Vite + React 19 + Tailwind CSS v4 web app & Cloudflare Workers config
│       ├── migrations/   # D1 migrations for maps, sharing, AI, revisions, document blocks, collaboration, reviews, templates & sidebar preferences
│       └── worker/       # Google / Turnstile auth, D1 drafts/revisions/collab, sharing & Pro AI proxy
└── packages/
    ├── core/             # Document schema, 9 layout engines, 18 templates, 15 palettes, Loro CRDT & I/O codecs
    ├── editor/           # Hybrid canvas, TipTap editor, Find & Replace, Outliner, Pitch Mode & chrome UI
    └── ai/               # Streaming SSE protocol, structured patcher & node-level AI action builders
```

---

To reuse the engine or embed the React editor in another project, see the
[SDK integration guide](docs/PACKAGES.md) and [standalone React example](examples/embedded-editor/).
Maintainers: see the [npm release runbook](packages/AGENTS.md) for initial authorization and daily releases.

Product planning: see the [competitive strategy and execution plan (Chinese, 2026-12-11)](docs/COMPETITIVE_STRATEGY_AND_EXECUTION_PLAN_2026-12-11.md) for current competitor comparisons, positioning hypotheses, and the proposed implementation roadmap.

## Getting Started

### Prerequisites
- Node.js 22.13+ within major 22 (CI baseline; `.nvmrc` selects 22), or major 24 / 26.
- pnpm **12.21.0**, matching `packageManager` and the workflows.

The PDF dependency requires Node 22.13 or later. CI and deployment use Node 22; the npm release workflow keeps Node 24.22.3 for its publishing CLI. Node 26 is also supported for local development. See [the engineering validation record](docs/ENGINEERING_VALIDATION.md) for tested versions and build commands.

### Local Development

```bash
# Install the locked dependencies with pnpm 12.21.0
pnpm install --frozen-lockfile

# Initialize the local (not remote) D1 database
pnpm --filter @mindmap/web run db:local

# Start Vite on localhost:5173 and the local Worker on 127.0.0.1:8787
pnpm dev
```

The homepage showcase and public read-only `/view/:id` links work without sign-in; creating and editing maps requires signing in. For a real local login, copy `apps/web/.dev.vars.example` to the ignored `apps/web/.dev.vars`. Register the exact local web origin with Google and use a separate Turnstile widget permitting `localhost`. Do not reuse production secrets locally. The tests use a local D1 runtime and explicit Google/Turnstile fixtures, not live provider logins.

#### Parallel worktrees

Choose a different `LOOMIND_PORT_OFFSET` in **each tree's terminal** before initializing D1, starting services or running browser tests. Keep it for that tree. For example, use `0` in the first tree and `100` in the second:

```powershell
$env:LOOMIND_PORT_OFFSET = '100'  # Bash: export LOOMIND_PORT_OFFSET=100
pnpm --filter @mindmap/web run db:local
pnpm dev
```

With `100`, open `http://localhost:5273`. Vite proxies `/api` to `127.0.0.1:8887`, the Worker inspector uses `9329`, and Playwright uses `127.0.0.1:4297`. Defaults are `5173/8787/9229/4197`. `LOOMIND_DEV_PORT` overrides only the web port. The local launchers set `AUTH_ORIGIN` from the web port without rewriting `.dev.vars`, including `pnpm --filter @mindmap/web run dev:pro`. Run `preview` instead of `dev`, not alongside it. Offset zero keeps `apps/web/.wrangler/state`; other offsets use `apps/web/.wrangler/state-<offset>`. Changing the offset selects a different local database, not a migration of the old one.

Playwright checks its preview port (`4197 + LOOMIND_PORT_OFFSET`) against the [Fetch port blocking list](https://fetch.spec.whatwg.org/#port-blocking) before starting a server. For example, offset `1803` selects port `6000`, which browsers block. Choose a different unused offset for the test run. The launcher never remaps the port or moves existing D1 data.

Use separate browser profiles for simultaneous logins: cookies on the same host are not isolated by port. Stop services with Ctrl+C. If a port is occupied, stop its owner or choose another offset; do not reuse an unknown server. Build the web app in each checkout before `pnpm test:mobile --trace=retain-on-failure` or `pnpm exec playwright test -c playwright.pitch-charts.config.ts`. Each checkout has its own `apps/web/dist` and `.tmp/mobile-tests`; do not run two suites in the same tree at once.

### Scripts

```bash
# Type-check all workspace packages (including worker & web tests)
pnpm typecheck

# Run unit & Worker D1 tests (Vitest)
pnpm test

# Benchmark collaborative leaf renames on 1,001- and 3,001-topic maps (command time only)
pnpm exec vitest bench --run packages/core/test/loro-rename.bench.ts

# Benchmark idle collaboration polling against local D1 (1 or 8 concurrent readers)
pnpm exec vitest bench --run apps/web/test/collab-poll.bench.ts

# Build all packages and the web app
pnpm build

# After building: run touch-layout checks in Chromium and WebKit
pnpm exec playwright install chromium webkit
pnpm test:mobile
```

E2E browser flows do not run in PR CI or block production deployment. Run them locally with the commands above or on demand through the [E2E (manual) workflow](.github/workflows/e2e-manual.yml) in GitHub Actions. Manual runs cover eight mobile shards plus the Chromium and WebKit desktop Pitch chart projects, and retain failed browser diagnostics for seven days. CI still runs lint, type-checks, unit tests, builds and installed SDK package verification.

The manual browser jobs and SDK package verification use the same prebuilt Playwright image. When upgrading `@playwright/test`, update the image tag and digest in both `e2e-manual.yml` and `ci.yml` to match.

Mobile layout tests use loopback and explicit API fixtures. The Playwright static preview never proxies `/api` to the development Worker. Unmatched requests log a warning and return `501 UNHANDLED_FIXTURE_API`; register a Playwright route or use the local Worker harness for backend behavior.

The live editing tests run the built app against a real local Worker and D1, with isolated signed test accounts in Chromium and WebKit. They check unsaved changes in both canvases, late joining, retry, offline recovery, images and cold reopen; they do not call production, Google login or AI models. Set `LOOMIND_E2E_LARGE_FRAME=1` to require a successful frame larger than 192 KiB reaching the peer canvas without a full document reload. The transport test separately verifies byte-for-byte delivery.
The cloud-storage tests upload photos in the editor, reopen them in the other browser engine, download the earlier version, and check that over-limit edits stay on the originating device.

See the [collaboration polling benchmark report](docs/COLLAB_POLL_PERFORMANCE.md) for before/after timings and measurement limits.

### Login and storage

- **Google:** use a Web application OAuth client with authorized JavaScript origin `https://loomind.jeremyxie.com` (no path). The Google button returns an ID token to a JavaScript popup callback, so no authorized redirect URI or Google client secret is needed. `/api/auth/google` is a same-origin JSON endpoint, not a redirect target.
- **Turnstile:** use the Managed widget for `loomind.jeremyxie.com`. The Worker checks Siteverify success, hostname and `google_login` action before signing a session. `TURNSTILE_SITE_KEY` is public; `TURNSTILE_SECRET` is server-only. Store `GOOGLE_CLIENT_ID`, `TURNSTILE_SECRET` and an independent, randomly generated production `SESSION_SECRET` (at least 32 random bytes, encoded as hex or base64url) in the Worker's protected configuration. Never put secrets in `VITE_*`, the repository or the browser bundle.
- **Mindmaps & Sync:** cloud saves accept up to 4 MiB of UTF-8 document JSON, including embedded images. Oversized edits stay in this browser without replacing the last cloud version; reduce the map size to resume syncing. D1 keeps the latest 20 snapshots. Documents over 1 MiB share content-addressed blocks across revisions of the same map. Current state, blocks, and history commit together. Live CRDT updates have a separate limit.
- **Cost:** hosting and storage use Cloudflare Workers and D1. Hosted Pro uses its configured GPT gateway for search and generation. The app does not require Durable Objects, R2, or KV.

### Release to Cloudflare Workers

The existing `loomind` Worker, custom domain and D1 database are pinned in `apps/web/wrangler.jsonc`. PRs run GitHub Actions CI (`Verify`), and pushes to `main` automatically verify, record a D1 Time Travel recovery point, apply pending D1 migrations, deploy the Worker + static assets, and run live production smoke checks. Live checkpoint sync requires `0013_live_checkpoints.sql` before the new Worker handles requests. See [production deployment and recovery](docs/DEPLOYMENT.md) for recovery and rollback steps.

---

## Tech Stack

- **Frontend**: React 19 · TypeScript · Vite 6 · Tailwind CSS v4 · Radix UI
- **Canvas & Layout**: van der Ploeg flextree · rbush · Rough.js · TipTap · KaTeX
- **State & Sync**: Zustand · Immer · Zod · Loro CRDT
- **Export & Codecs**: fflate (`.xmind`) · jsPDF + svg2pdf.js · PptxGenJS
