# AI image matching and recovery

Search candidates and attached images are different outcomes. The `media-enrich` step reports how many distinct image URLs were found, assigned, and left for confirmation. The editor separately reports how many attached thumbnails were decoded and saved; a failed download remains visible as a failure with a retry action.

## Matching order

1. Search responses merge metadata by normalized image URL. A later structured source page or meaningful title can fill gaps left by Markdown `img-N` placeholders, without replacing an earlier valid URL or attribution.
2. Unique, specific source-page citations reserve their matching leaf nodes first. Original-language titles from grounded search can also identify an image when its path contains both the work's distinctive words and a corroborated creator. Ambiguous pages, occupied nodes, and generic root/category matches are not forced.
3. Audited catalogue records can relate opaque image identifiers to cited collection objects. `apps/web/worker/ai-image-catalogue.ts` records the NGA object `61379` / IIIF UUID relation from a pinned, public NGA dataset. The record is evidence data, not a translation of a node title. Future records need the same provenance and exact identity tests.
4. Confirmed assignments emit a map patch before waiting for optional catalogue metadata, pending image search, or the semantic matcher. The matcher receives only unresolved images and empty nodes. A deadline preserves confirmed patches; explicit user cancellation remains cancellation.

Optional metadata requests are limited to known cited museum catalogue routes, four pages, 512 KiB per page, and one shared 2.5-second deadline. Redirects are rejected. Live museum availability is not required for the incident regression.

The editor uses its host's authenticated image proxy, validates raster bytes, decodes and shrinks thumbnails with the existing image pipeline, and writes them into normal document assets. Persistence runs inside the AI transaction so one Undo reverts the turn. Async writes re-check the live node and resource before applying; they cannot resurrect deleted nodes or overwrite a replacement image. Hosted proxy limits and authorization remain unchanged. See [SDK integration](PACKAGES.md) for the optional proxy hook.

The proxy and standalone editor normalize the legacy JPEG MIME alias `image/jpg` to `image/jpeg`. The incident's WikiArt candidate uses this alias. Other unsupported content types remain rejected, and successful browser decoding is still required before saving a thumbnail.

## Regression evidence

`apps/web/test/fixtures/monet-image-replay.json` contains the incident's 16 original node titles/citations and seven image URLs, with anonymized IDs. It retains the three relevant original-language source titles from the saved search UI. The provider's raw search response was not retained, so the parser regression reproduces the observed Markdown-plus-JSON loss separately.

The expected assignments are `img-2` → 《撑阳伞的女人》, `img-4` → 《麦垛》系列, and `img-6` → 《睡莲》系列. The other four candidates require additional evidence. Tests cover failed metadata requests, semantic timeout after the three assignments, cancellation, occupied nodes, ambiguous sources, repeat execution, decoded asset persistence, a fresh browser session with external image hosts blocked, and retry after corrupt image bytes. Browser image bytes are controlled raster fixtures; these tests do not establish third-party availability or production health.

## Repairing an existing map

Use the current editor and its normal collaboration/save path. Do not write a modified exported snapshot directly into D1 or replace the live document through a legacy save: that can discard concurrent collaboration history.

1. Export a full JSON backup and record the affected topic IDs, citations, and current images. Read the saved search candidates from the same generation.
2. Match candidates against the current citations and verified catalogue evidence. Before each insertion, select the current topic by its stable ID, verify the expected title/citation, and skip it if it already has an image or no longer exists.
3. Insert only the verified image through the search card's insert action. The editor decodes the thumbnail before applying `topic/setImage`. Wait for the normal **Synced** acknowledgement. If access or document state changes, re-read it instead of forcing the stale operation.
4. Reopen and export again. Check the same topic IDs, unchanged text/structure and manual images, and the expected decoded image assets. A second pass must add zero images because those target IDs are already illustrated.

Code merge, deployment, and repair of a particular user's saved map are separate outcomes and must be reported separately.
