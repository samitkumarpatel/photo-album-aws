# Stillroom photo albums

A React single-page app served by Spring Boot, with a REST API for albums and media.

The AWS deployment plan lives in [docs/aws-architecture-plan.md](docs/aws-architecture-plan.md).
Work still to do is tracked in [docs/pending-tasks.md](docs/pending-tasks.md).
The Terraform that provisions it lives in [infrastructure/README.md](infrastructure/README.md).

## Run locally

Requirements: Java 25, Node.js, and npm.

```sh
cd frontend
npm install
npm run build
cd -
./mvnw spring-boot:run
```

Frontend source, npm manifests, and Vite config live under the root `frontend/` folder. Vite writes only its compiled bundle into `src/main/resources/static`, which Spring Boot packages and serves. For UI development with hot reload, run `npm run dev` from `frontend/` in one terminal and `./mvnw spring-boot:run` from the project root in another; Vite proxies `/api` to port 8080.

## REST endpoints

- `GET /api/albums` — list albums with photo summaries
- `POST /api/albums` — create an album (`{"name":"Weekend away","description":"..."}`)
- `GET /api/albums/{albumId}` — album details
- `PATCH /api/albums/{albumId}` — rename an album or change its description (`{"name":"Lisbon"}`)
- `DELETE /api/albums/{albumId}` — delete an album, its stored media, and its share links
- `POST /api/albums/from-selection` — create a private album with independent copies of 1–100 ready photos or videos; body: `{"name":"Favorites","description":"","items":[{"albumId":"…","photoId":"…"}]}`. A failed copy removes the new album and its media.
- `POST /api/albums/{albumId}/uploads` — start an upload (`{"filename":"beach.jpg","contentType":"image/jpeg","size":2483112}`, 100 MB maximum); returns a URL to `PUT` the raw file to (S3 presigned, or an API route in memory mode)
- `POST /api/albums/{albumId}/uploads/{photoId}/complete` — confirm the file arrived; the photo moves to `PROCESSING`, then `READY` once thumbnails exist
- `POST /api/albums/{albumId}/photos` — deprecated multipart upload; too large for Lambda's 6 MB request limit
- `GET /api/albums/{albumId}/photos` — list media; each photo has `status`, `width`, `height`, `takenAt` and `urls` (`thumbnail`, `display`, `original`, `download`)
- `GET /api/albums/{albumId}/photos/{photoId}?size=thumbnail|display|original` — the media itself; streamed in memory mode, a redirect to a signed URL in S3 mode
- `PUT /api/albums/{albumId}/photos/{photoId}` — save an edited image as a new version, keeping the earlier originals
- `DELETE /api/albums/{albumId}/photos/{photoId}` — delete media, including unfinished uploads
- `POST /api/albums/{albumId}/shares` — create a view-only token link with an expiry (`{"amount":2,"unit":"WEEKS","label":"Family","recipient":"person@example.com"}`; units: `HOURS`, `DAYS`, `WEEKS`, `MONTHS`, `YEARS`)
- `GET /api/albums/{albumId}/shares` — active links, soonest expiry first; owner album responses also include these in `shares`. Public album responses do not expose the owner's share tokens.
- `DELETE /api/albums/{albumId}/shares/{token}` — revoke a link before expiry. New visits fail immediately. Newly issued shared media URLs expire within five minutes, capped by the link expiry; downloaded or already displayed content cannot be recalled. URLs issued before this change keep their original lifetime.
- `GET /api/shared/{token}/status` — validate a link without issuing media URLs; the shared frontend checks every 30 seconds and refreshes media URLs every four minutes while visible.
- `GET /api/shared/{token}` and `GET /api/shared/{token}/photos/{photoId}` — read an album through a valid share link

## Background removal and collages

Open a photo's editor and choose **Background → Remove background**. Portrait matting uses [Xenova/MODNet](https://huggingface.co/Xenova/modnet) (Apache 2.0) through Transformers.js in a Web Worker. Photos stay on the device during inference; first use downloads model weights from Hugging Face and the WebAssembly runtime from jsDelivr. This model works best with people and is not a general object segmentation model. Removal can be canceled, restored, undone and redone. Choose transparency (automatically saves PNG), a solid color, background blur, or an uploaded replacement image. Restore and erase brushes refine the mask; brush strokes follow crop, rotation and flip changes. Save as a copy or replace the photo. The preview uses a checkerboard for transparency.

For collages, use **Select photos & videos** on Photos or an album page, select **2–9 ready photos**, and choose **Create collage**. Choose Grid, Mosaic, Featured photo beside or above, Side by side or Stacked, or start from a template. Drag photos to frame them, zoom, add captions and a title, and customize spacing, borders and rounded corners. Save a new JPEG to the chosen album at 2400 or 4000 pixels on its longest side. Source photos are retained. Videos can be included in album selections, but cannot be included in collages.

## Creative features

- **Selective editing:** choose **Adjust → Selective editing** to add a brush, linear gradient, radial gradient or portrait selection. Paint or erase with size, softness and opacity controls; feather gradients, invert selections, and turn on the red selection overlay. Under **Light and color**, adjust local exposure, warmth, saturation and strength. Name, enable/disable, duplicate or delete each adjustment under **Name and manage**. Each completed stroke has its own undo step; canceled strokes are discarded. Zoom to 2×/4× and choose **Pan / view** to work on details. Keyboard users can move the brush with arrows and add a dab with Space/Enter; gradient position controls support keyboard placement.
  Masks stay aligned through crop, rotation, straightening and flips, and survive save/reopen, version restoration, copies and recovery. Batch editing retains each photo's own masks; color presets do not transfer selections between photos. Portrait selection reuses the existing local person-matting tool or a saved background mask, captures an independent snapshot, and allows brush refinement. It is intended for people, not general object selection. Up to 12 local adjustments and 120 refinement strokes per selection are supported within the existing 2 MB recipe limit. Very long strokes are simplified. Local contrast/sharpness/blur and general object segmentation remain later work.
- **Advanced color editing:** in the photo editor, choose **Adjust → Levels, Curves, or Color mixer**. Levels offers black/white points and midtone gamma. Curves uses five editable RGB composite points with slider and numerical controls. The mixer adjusts hue, saturation and lightness across eight feathered color ranges. Enable **Histogram** for the edited preview and shadow/highlight channel-clipping percentages. These controls are saved in the recipe and use the same processing for preview, export and batch editing.
- **Split comparison and personal presets:** the editor's split button compares the original with the edit using the current crop and orientation; move the comparison slider with touch, mouse or keyboard. It is temporarily unavailable while cropping, erasing or refining backgrounds. Hold-to-compare remains available, including for reopened saved edits. Under **Filters → Personal presets**, save, apply or delete a named color look. Saved looks are available across albums and in **Batch edit photos → Preset**. Applying a personal preset replaces tonal/color settings; crop, background masks/assets, erased areas, captions, watermarks and export size stay specific to the photo. Presets use the current single-owner library and persist in DynamoDB mode; memory-mode presets are lost on restart.
- **Crop selection:** in the photo editor, choose **Crop → Draw selection**, then drag across the photo to choose a free crop. A rule-of-thirds grid and shaded outside area show what will be kept. Move the selection or resize its edges/corners; focused handles also support arrow keys (Shift for larger steps). Aspect presets, rotation, undo and saving continue to use the same crop.
- **Creative effects:** open a ready photo and choose **Creative effects** in the viewer (or Photo options on mobile). **Cinematic animation** estimates depth locally and makes a short looping video with orbit, pan or zoom movement. **Tap to focus** simulates a depth-of-field blur. **Pop-out photo** combines an automatic person cutout or painted selection with a frame and caption. **Selective color** keeps painted areas in color and adjusts the rest. **Living photo** adds a gentle loop to painted areas. Download images or videos, or save a new copy to the album. These use estimated masks and depth; fine edges can need brush cleanup. Video format depends on browser support.
- **Tilt-controlled 3D:** from a generated 3D preview, choose **Use phone tilt** and allow motion access when prompted. The interactive download also offers tilt where the browser supports motion events. Drag and keyboard controls remain available.
- **3D photos:** open a ready photo and choose **Create 3D photo** (in Photo options on mobile), then **Generate 3D photo**. Depth Anything V2 Small estimates depth locally in a Web Worker; first use downloads model weights from Hugging Face. Drag the preview or use arrow keys, adjust depth strength, and download an offline interactive HTML file. The original is unchanged. This is a simulated depth effect, not an Apple spatial HEIC, VR stereo image, or video; occluded detail cannot be recovered and edges may stretch. WebAssembly and WebGL are required. Preview/export resolution is capped at 1600 pixels on the longest edge. Generated depth is not stored in the album; regenerate it when reopening or keep the downloaded file.
- **Favorites:** use the heart on a photo/video tile or in its viewer, then use the Favorites filter in Photos or an album. Favorites are owner preferences; public shared galleries stay view-only. The cover star remains separate.
- **ZIP downloads:** select ready items and choose Download, or use Album options → Download album ZIP. Originals retain their filenames and bytes; duplicate filenames receive numbered suffixes. Progress and cancellation are supported, and an incomplete ZIP is never saved. Archives are limited to 512 MB; use smaller selections for large albums.
- **Recently Deleted:** album/photo deletion from the UI retains media, recipes, versions and preferences for 30 days. Open Recently Deleted from Albums to restore or permanently delete items. Restore a deleted album before restoring an individually deleted photo inside it. Share links are revoked on album deletion and are not revived on restore. Expired media cleanup runs when Recently Deleted is accessed; a periodic cleanup job is future work. Unfinished upload cleanup and existing permanent-delete API routes keep their previous behavior.
- **Bulk organization:** select photos/videos and choose Move, Copy or Delete. Move/Copy target an existing album, preserve retained versions and recipes, and regenerate derivatives. Failed transfers keep the source intact; progress, stopping between items and retry of unfinished items are supported. Copies have independent media objects.
- **Photo ordering:** Album options → Arrange photos supports drag/drop and keyboard/touch move buttons. Saved order applies to owner/shared galleries and slideshows; new uploads remain visible after ordered items. The gallery also offers upload-date, capture-date and filename sorting.

- **Saved edits and history:** reopen the editor to adjust saved settings against the retained source, instead of repeatedly applying edits to exported pixels. The viewer's clock button previews versions, compares with the current image, and restores a version as a new edit. Save as copy creates an independent source and recipe. History metadata starts with edits made after this feature was added; older images start at their earliest recorded version.
- **Batch editing:** select ready photos and choose **Batch edit photos**. Apply a preset, resize, or watermark to up to 100 photos, saving copies or replacing with history retained. Processing is sequential, shows per-photo results, supports stopping after the current photo and retrying unfinished photos. Videos are excluded.
- **Album presentation:** open **Album options → Album presentation** for a cover photo, classic/dark/warm/minimal theme, brand name, logo, slideshow timing and presentation watermark. Owner and shared galleries use the same presentation. Slideshow supports photos and videos, pause, previous and next. Presentation watermarks are visual overlays; use photo/batch watermarks to stamp exported images.
- **Sharing management:** the **Sharing** page lists albums with active links. Links have optional labels and recipient emails, editable expiry, copy/open/invite actions and revocation. Email invitation opens a draft in the user's email app; the application does not send email or restrict a link to the named recipient.

Creative metadata uses `EXTRA#` records within existing DynamoDB album partitions. Versioned originals remain in object storage; larger recipes, background assets and masks are stored under `recipes/{albumId}/{photoId}/vN.json` (2 MB per recipe). Photo/album deletion also cleans associated recipes and version records. In memory mode all data is lost on restart. No new AWS resources are required.

Selective editing uses recipe schema version 3. Brush paths and gradients use source-relative coordinates; portrait snapshots are embedded PNG masks capped at 1024 pixels on the longest edge. The renderer applies local adjustments after global corrections, before replacement backgrounds and captions/watermarks. The saved viewing image is flattened, while the retained source and recipe remain editable. Personal color presets keep their separate version 2 format and exclude masks.

Email-code sign-in, private libraries and user management are described in [docs/cognito-auth-plan.md](docs/cognito-auth-plan.md); local development needs no sign-in. Password-protected links and subscription enforcement remain deferred until after the photo and album work, as requested for development.

### Creative API

- `GET /api/editor-presets`, `POST /api/editor-presets` — list/create named color presets, with `{ "name": "Summer", "look": { "schemaVersion": 2, "adjust": {}, "filter": {}, "auto": {}, "levels": {}, "curve": [], "hsl": {} } }`. Creation requires complete color settings as supplied by the editor; numeric ranges and known filters/color channels are validated.
- `DELETE /api/editor-presets/{id}` — delete one preset idempotently. Presets are separate from album metadata and survive album deletion; DynamoDB records use `PREFERENCES#default` with `PRESET#{id}` sort keys in the existing table.
- `PUT /api/albums/{albumId}/photos/{photoId}/favorite` — set `{ "favorite": true|false }` idempotently.
- `PUT /api/albums/{albumId}/order` — persist `{ "photoIds": ["…"] }`, a complete permutation of current album photo/video IDs.
- `POST /api/albums/{albumId}/photos/{photoId}/trash` and `POST /api/albums/{albumId}/trash` — recoverable deletion.
- `GET /api/trash`, `POST /api/trash/{id}/restore`, `DELETE /api/trash/{id}` — list/reclaim expired recovery records, restore, or permanently delete.
- `POST /api/albums/{albumId}/photos/{photoId}/transfer` — copy/move to an existing album using `{ "destinationAlbumId": "…", "mode": "copy"|"move", "version": 1 }`; version checking protects concurrent edits. The frontend processes selections one item at a time.

- `GET /api/albums/{albumId}/photos/{photoId}/edit` — retained source URL, source version and current recipe.
- `GET /api/albums/{albumId}/photos/{photoId}/versions` — current and archived version previews.
- `GET /api/albums/{albumId}/photos/{photoId}/versions/{version}/media` — original pixels for a version.
- `POST /api/albums/{albumId}/photos/{photoId}/versions/{version}/restore` — restore as a new version.
- `POST /api/albums/{albumId}/photos/{photoId}/copy-source` — create an independent editable source (`{"version":1}`).
- `POST /api/albums/{albumId}/photos/{photoId}/replacement` — start a staged presigned replacement with filename/contentType/size and optional `editRecipe` including `baseVersion`.
- `POST /api/albums/{albumId}/photos/{photoId}/replacement/{uploadId}/{version}/complete` — promote uploaded pixels and persist the recipe; same request body as the intent.
- `GET` / `PUT /api/albums/{albumId}/presentation` — gallery theme, cover photo, logo, brand name, watermark and slideshow timing.
- `PATCH /api/albums/{albumId}/shares/{token}` — set a future `expiresAt`, label and recipient. Expired or revoked links require a new link.

## S3 media storage

In the frontend, use **Select photos & videos** on Photos or an album page, choose items, and select **Create album**. New albums stay private until a share link is created. Album cards and pages show Private or Shared, the active link count, and a way to manage expiry and revoke links. The photo editor includes captions with color, size and position controls, blur, and Portrait, Landscape and Golden hour presets alongside its existing adjustments and crop tools.

S3 access goes through [Spring Cloud AWS](https://docs.awspring.io/spring-cloud-aws/docs/4.0.0/reference/html/index.html), which auto-configures the AWS SDK v2 clients. Browsers upload straight to S3 with presigned `PUT` URLs locked to the file's size and type, and read media through signed URLs: CloudFront when `PHOTO_ALBUM_CDN_DOMAIN`, `PHOTO_ALBUM_CDN_KEY_PAIR_ID` and `PHOTO_ALBUM_CDN_PRIVATE_KEY` are set, otherwise S3 presigned `GET`. The bucket needs a CORS rule allowing `PUT`, `GET` and `HEAD` from the site's origin. Credentials come from the SDK default provider chain, so prefer an attached IAM role in AWS and a named AWS profile for local work.

```sh
export PHOTO_ALBUM_STORAGE_MODE=s3
export PHOTO_ALBUM_S3_BUCKET=your-private-bucket
export PHOTO_ALBUM_S3_PREFIX=photo-album
export AWS_REGION=eu-north-1
./mvnw spring-boot:run
```

`PHOTO_ALBUM_STORAGE_MODE=memory` is the default and needs no AWS account. `AWS_REGION` maps to `spring.cloud.aws.region.static` and defaults to `eu-north-1`. Any other `spring.cloud.aws.*` property, such as a custom endpoint, can be set the usual Spring Boot way.

For S3 mode, the application role needs `s3:PutObject`, `s3:GetObject`, and `s3:DeleteObject` on `arn:aws:s3:::your-private-bucket/photo-album/*`, and `s3:ListBucket` on the bucket for that prefix. No public ACL is set; keep S3 Block Public Access enabled.

Uploaded originals are processed into WebP thumbnail (400 px) and display (2048 px) images, and their size and capture date are read from EXIF. HEIC, HEIF and AVIF are decoded with libheif's `heif-dec`, which the Lambda image includes; locally, install it with `sudo apt install libheif-examples` (or `brew install libheif`), otherwise these photos have no thumbnails. HEIC originals are kept as uploaded, and browsers that can't open them convert them on the device when editing. Locally this runs inside the API (`PHOTO_ALBUM_PROCESSING_MODE=in-process`, the default). On AWS, S3 events go through SQS to a worker Lambda (`processing.S3EventWorkerHandler`) and the API sets `PHOTO_ALBUM_PROCESSING_MODE=events`.

## DynamoDB album data

Albums, photo records and share links live behind `AlbumRepository`. By default they stay in process memory and are lost on restart. To keep them in DynamoDB:

```sh
export PHOTO_ALBUM_DATA_MODE=dynamodb
export PHOTO_ALBUM_TABLE=photo-album
./mvnw spring-boot:run
```

The table must already exist. It uses string keys `pk` and `sk`, a global secondary index `gsi1` on `gsi1pk` and `gsi1sk` with all attributes projected, on-demand billing, and TTL on the `ttl` attribute. `src/test/resources/localstack/init-aws.sh` shows the exact definition, and [docs/aws-architecture-plan.md](docs/aws-architecture-plan.md) explains the key design.

The application role needs `dynamodb:GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`, `BatchWriteItem`, and `ConditionCheckItem` on the table and its `gsi1` index.

## Testing with LocalStack

Integration tests run against real AWS APIs in a throw-away [LocalStack](https://www.localstack.cloud/) container, started by Testcontainers. Docker or a compatible engine must be running.

```sh
./mvnw test
```

- `TestcontainersConfiguration` starts `localstack/localstack:3` and registers it with `@ServiceConnection`, so every Spring Cloud AWS client points at the container.
- The `localstack` profile switches media to S3 and album data to DynamoDB, and enables S3 path-style access.
- `src/test/resources/localstack/init-aws.sh` creates the bucket and the DynamoDB table when LocalStack is ready. Add new buckets, tables, or queues there; the application never creates AWS resources itself.
- Annotate a test with `@Import(TestcontainersConfiguration.class)` and `@ActiveProfiles("localstack")` to run it against LocalStack.

To run the whole app locally against LocalStack instead of memory or real AWS:

```sh
./mvnw spring-boot:test-run
```
