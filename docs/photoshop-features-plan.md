# Photoshop-inspired editing plan

Prepared 2026-11-03. Phases 1–2 are implemented locally; Phases 3–4 remain planned. Deployment is separate.

## Recommendation

Build a focused photo editor around improving album photos: selective adjustments, precise color correction, small repairs and optional AI cleanup. Preserve the existing simple editing workflow and expose advanced controls progressively.

The strongest first release is **adjustment brushes + radial/linear masks + Levels/Curves + reusable presets + split comparison**. Follow with healing/clone tools and stronger subject selection. AI object removal is the highest-value cloud addition, but should follow the existing [AI features plan](ai-features-plan.md).

## Existing foundation

Checked against `frontend/src/ui/editor/PhotoEditor.jsx`, `imageOps.js` and the current README:

- Auto enhancement; exposure, brightness, contrast, highlights/shadows, saturation/vibrance, warmth/tint, clarity, sharpening, denoise, grain, blur and vignette.
- Filters, crop selection/aspect presets, straightening, rotation and flipping.
- A text caption and watermark; batch presets, resize and watermarks; a separate collage editor.
- Local portrait background removal with restore/erase brushes, transparent/color/image/blur backgrounds.
- Undo/redo, hold-to-compare, retained sources, saved recipes, save as copy and version restoration.
- Depth and creative effects, including selective color, outside the main editor.
- The current Eraser removes selected pixels to transparency. It does not heal or fill an object-sized hole.

Existing adjustments and saved edits should be extended rather than reintroduced as new features. Portrait matting is not general object selection, and the separate selective-color effect is not a general local-adjustment system.

## Ranked additions

Effort is relative to this repository, not a delivery commitment. L means a substantial renderer/workflow change; XL adds model evaluation or cloud processing.

| Priority | Feature | What the user gains | Proposed execution | Effort |
| --- | --- | --- | --- | --- |
| 1 | Local adjustments and masks | Brighten a face, darken a sky or soften a background without changing the whole photo. Brush/erase, feathering, opacity, radial and linear gradients. Start with exposure, warmth and saturation. | Browser | L |
| 2 | Levels, Curves and histogram | Recover tonal balance and create controlled contrast. Start with black/white points, midtones and an RGB composite curve; add channel curves later. | Browser | M–L |
| 3 | Before/after split and personal presets | Judge edits clearly, save a favorite look and apply it to an album selection. | Browser + existing metadata storage | S–M |
| 4 | Healing brush and clone stamp | Repair dust, small blemishes and scratches. Clone samples a chosen source; healing blends a sampled patch with surrounding tone. | Browser, with worker evaluation | L |
| 5 | HSL/color mixer | Adjust one color range, such as blue sky or green foliage, without shifting all colors. | Browser | M |
| 6 | Subject/object selection and better edge refinement | Select people or objects, invert the selection, then adjust or replace the background. Include manual correction and feathering. | Browser model evaluation first | XL |
| 7 | AI Remove object | Paint over an unwanted person, cable or object and preview a reconstructed background. | Cloud job pipeline | XL |
| 8 | Editable text/image overlays | Multiple captions, logos or stickers with move, resize, rotation, opacity, visibility and stacking order. | Browser + stored assets | L |
| 9 | Perspective correction | Fix leaning buildings and photographed documents with vertical/horizontal corrections and a guided four-corner mode. | Browser | L |
| 10 | Generative expand/background | Extend an image to fit an album cover or create a new background around a retained subject. | Cloud job pipeline | XL |

Presets and split comparison rank highly for value versus effort; implement them early even though selective editing is the flagship addition. Small sampled repairs and large AI object removals are separate tools with separate quality expectations.

## Delivery phases

### Phase 1 — Color control and reusable editing

1. Extract shared document/history and renderer interfaces from the large editor component as needed for these features.
2. Add split comparison, histogram and clipping indicators.
3. Add Levels and an accessible curve editor, with numerical controls and reset.
4. Add HSL color ranges and personal presets, usable by the existing batch editor.

Preset scope: color/tonal settings only initially. Do not transfer crop, masks, retouch coordinates, text or image assets between unrelated photos. Store named presets as small metadata documents using existing repository/storage conventions.

Acceptance: old recipes retain their appearance; presets reopen and work in batch; transparent pixels remain transparent; preview and export agree; comparison works with touch and keyboard.

### Phase 2 — Selective editing

1. Add a reusable mask representation and source-coordinate mapping.
2. Offer brush/erase, size, softness and opacity; then linear/radial gradient masks.
3. Allow several named adjustments with visibility, strength, duplicate and delete controls.
4. Start with local exposure, warmth and saturation; add local contrast/sharpness/blur only after the rendering model supports their spatial behavior correctly.
5. Reuse portrait masks as a starting selection with manual refinement. Evaluate general subject/object segmentation separately.

Acceptance: masks remain aligned after crop/rotate/flip, survive reopen and version restoration, support undo per stroke and export at source resolution. Check portrait edges, thin objects and mobile painting. Users can always correct automatic selections.

### Phase 3 — Repair and composition

1. Add clone stamp with explicit sample selection and a sampled healing brush for small defects.
2. Keep transparency erasing clearly distinguished from retouching in tool names and hints.
3. Extend the current caption into multiple text/image overlays with basic stacking and opacity.
4. Add perspective correction after establishing how geometry interacts with masks, overlays and sampled repairs.

Acceptance: sampling coordinates and stroke order replay consistently; repeated saves do not accumulate damage; copy/move/history preserve overlay assets; downloads match the preview. Test high-frequency textures and edges where healing can fail visibly.

### Phase 4 — Optional AI cleanup

Reuse the [AI plan](ai-features-plan.md): selected-region removal first, then generated backgrounds and expansion. Choose providers/models using a measured benchmark at implementation time; this plan does not endorse the existing document's model shortlist as independently verified.

Use explicit Generate actions, asynchronous jobs, draft comparison and acceptance into a copy or new version. Paid public endpoints depend on the owner access boundary already identified in that plan; local editing can proceed under the current development sequence.

Acceptance: preserve pixels outside the agreed edit region through application compositing, reject stale replacements, handle failed/canceled jobs, prevent duplicate acceptance and retain accepted raster results without rerunning generation when reopened. Evaluate actual cost, completion time and visual artifacts before choosing a default service.

## Technical approach

- **Document model:** version the recipe schema and migrate older recipes safely. Distinguish global settings, local adjustments, retouch operations and overlays. Retain immutable raster bases and the current conditional save/version workflow.
- **Rendering:** define and test a fixed order: source → sampled repairs → global tonal/color operations → local masked operations → geometry/background composition → overlays/watermark → export. Resolve background-mask behavior explicitly so old recipes keep their output. Preview and export must use the same order and parameter semantics.
- **Masks and assets:** store coordinates relative to the source; do not bake them into the 1600-pixel preview. Reuse existing transform helpers for affine operations; perspective correction will require inverse projective mapping. Store large masks/assets separately with recipe references as necessary; the current 2 MB recipe ceiling cannot accommodate arbitrary layers or long painting sessions.
- **Performance:** retain reduced previews, cache intermediate results and evaluate Web Workers/OffscreenCanvas for expensive operations. Measure representative phones and large originals before choosing WebGL/WebGPU or raising preview limits. Handle memory/unsupported-device failures without losing the edit document.
- **Persistence:** include referenced assets in copy/move, history, deletion and recovery lifecycles. Save an independently editable document with a flattened viewing/download image. Ordinary browser edits should not require new AWS compute resources; separate asset persistence may require backend changes.
- **Interaction:** use task-oriented controls such as Adjust, Select, Retouch and Text. Keep advanced controls within their tool panel, support zoom/pan while painting, accessible inputs and clear reset controls. Avoid adding a separate top-level tab for every feature.

## Defer

Full PSD import/export, unrestricted layer blending/smart objects, CMYK/prepress, RAW development, advanced frequency separation, liquify and plugin compatibility. These introduce much larger document, color-management or rendering requirements than the album workflow currently needs. Revisit only with demonstrated user demand.

## Verification and release

Use deterministic image fixtures to verify neutral settings, tonal mappings, alpha preservation, feathered-mask blending, transform alignment and sampled repairs. Include recipe migrations and save/reopen/export integration checks; use backend lifecycle tests when asset persistence changes. Review visual results on portraits, landscapes, low light, transparent PNGs and large images, on desktop and a representative phone. Track each phase's local verification and deployment separately.

This roadmap supplements the album roadmap. Phases 1 and 2 were authorized for implementation following review of this plan; the other album features keep their existing schedule.

## Delivery status

Phase 1 adds Levels, five-point piecewise-linear RGB composite Curves, an eight-range HSL mixer, a luminance histogram with clipping percentages, split comparison and server-stored personal presets shared with batch editing. Older recipes inherit neutral advanced settings. Phase 1 introduced recipe schema version 2, retaining the source/version workflow. Split comparison aligns the original to the current geometry and pauses for crop, transparency erasing, background-brush tools and selective painting.

Preset storage uses owner preferences (`PREFERENCES#default`, `PRESET#{id}`) in the existing DynamoDB table, independently of album deletion. No new AWS resources are required. This matches the application's current single-owner development model; account integration must scope preference keys and access to the signed-in owner.

Curves currently interpolates five fixed input anchors; arbitrary control-point placement and individual RGB channel curves remain future work. Histogram and clipping statistics describe a reduced edited preview; they are not RAW sensor clipping measurements. Retouching, overlays, perspective and cloud AI additions from later phases are not implemented in this release. Deploy the API before the frontend so the preset endpoints are available.

Phase 1 verification completed locally:

- All 24 frontend tests and the production Vite build passed. Deterministic checks cover old-recipe compatibility, tonal mappings, HSL isolation/feathering, alpha, histogram counts and color-only preset application/serialization.
- 63 targeted backend tests passed across the preset API, memory repository, album controller and organization suites. All 22 DynamoDB repository integration tests passed against LocalStack, including owner-preference isolation, exact-key deletion and persistence through a new repository instance.
- Headless Chromium checks passed at 1400 × 950 and 375 × 667: advanced controls, histogram, split comparison, preset creation, save/reopen, undo and two-photo batch copies. PNG export matched preview pixels exactly for the fixture. The narrow-layout check confirmed the preview remains visible and advanced controls scroll within the panel. Physical-device performance and other browser engines were not measured.
- Temporary browser fixtures were removed. No deployment was performed.

### Phase 2 — implemented locally

**Adjust → Selective editing** adds source-relative brush, linear and circular radial masks with paint/erase refinement, softness, opacity, gradient feathering, inversion and a red selection preview. Local exposure, warmth and saturation run after global corrections on the transformed original, before replacement backgrounds and overlays. This preserves the established renderer's geometry/background behavior and leaves old recipes unchanged.

Multiple adjustments have names, enable/disable, strength, duplicate, delete and reset controls. Completed strokes are committed individually to undo history; drafts and canceled strokes do not enter the document. Keyboard dabs and gradient position controls supplement pointer input. Fit/2×/4× views and explicit pan mode support detail work without changing export geometry.

Portrait selection reuses the existing local MODNet worker or a retained background mask, including its brush refinements. Each selection captures an independent PNG alpha snapshot at up to 1024 pixels on the longest edge. Portrait quality retains the existing model's limitations; general object/subject segmentation requires a separate evaluation and was not added. Local contrast, sharpening and blur remain deferred as specified in this phase.

Recipe schema version 3 adds `localAdjustments`; older recipes normalize to an empty list. Vectors and embedded portrait masks travel with the existing recipe through source copies, version restoration, batch editing, transfers, deletion and recovery. Personal color presets keep their version 2 format and preserve the target photo's own masks. No new backend endpoints, asset lifecycle or AWS resources are needed for Phase 2.

Limits: 12 adjustments, 120 refinement strokes per selection, and the existing 2 MB recipe cap. Very long strokes are simplified within a 2000-point working bound. Existing strokes are not silently dropped to make space. The editor checks recipe size before export. Brush tiles are clipped to output bounds, and preview alpha caching is limited to 16 MB. Decoded portrait resources are released once no current/undo document refers to them.

Phase 2 verification completed locally:

- All 30 frontend tests and the production build passed. New deterministic checks cover coordinate round trips through crop/rotation/flips/straightening, recipe migration, malformed masks, selective blending, alpha preservation and preset isolation.
- All 16 targeted backend tests passed across album organization and preset APIs. A new lifecycle regression verifies embedded portrait masks and brush refinements through version restoration, independent transfer copies, trash recovery and source purge.
- Headless Chromium passed real-canvas opacity, feathering, erase, linear/radial falloff and transformed-mask alignment checks. A 1000 × 800 crop of an 80 MP source never allocated a mask canvas larger than 800,000 pixels. A synthetic 1600 × 1067 preview with three adjustment types measured approximately 188 ms initially and 25 ms with cached masks on the local desktop; this is not a mobile performance guarantee.
- Browser workflows passed at 1400 × 950 and 375 × 667: paused/consecutive strokes with exact undo/redo, inversion, zoom/pan, duplicate/hide/delete, gradient placement, retained portrait-mask snapshot/refinement, save/reopen, PNG pixel equality, batch copies, keyboard painting, emulated touch painting and touch cancellation. Portrait reuse used a deterministic retained mask fixture; new model inference quality and physical-device performance were not re-benchmarked.
- Temporary fixtures were removed; deployment remains pending.

## Photoshop references

- [Adobe Photoshop features](https://www.adobe.com/products/photoshop/features.html): reference for selective adjustment, layer-mask and generative editing workflows.
- [Adobe Remove tool](https://helpx.adobe.com/photoshop/desktop/repair-retouch/remove-objects-fill-space/remove-unwanted-objects-and-distractions.html): reference for object/distraction removal as a distinct operation from transparency erasing.

These are feature references, not a proposal to integrate Adobe software or APIs. Implementation choices and priorities above are recommendations based on this repository.
