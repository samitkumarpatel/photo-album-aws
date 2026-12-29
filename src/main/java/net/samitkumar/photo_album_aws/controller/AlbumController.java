package net.samitkumar.photo_album_aws.controller;

import net.samitkumar.photo_album_aws.*;
import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import net.samitkumar.photo_album_aws.users.AccessInterceptor;
import net.samitkumar.photo_album_aws.users.CurrentUser;
import net.samitkumar.photo_album_aws.media.MediaSize;
import net.samitkumar.photo_album_aws.media.MediaUrlSigner;
import net.samitkumar.photo_album_aws.media.MediaUrls;
import net.samitkumar.photo_album_aws.processing.ProcessingTrigger;
import net.samitkumar.photo_album_aws.upload.UploadUrlSigner;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.InvalidMediaTypeException;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;
import java.security.SecureRandom;
import java.util.*;
import java.util.regex.Pattern;

@RestController
@RequestMapping("/api/albums")
public class AlbumController {
    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(AlbumController.class);
    /** Largest accepted file, matching spring.servlet.multipart.max-file-size. */
    public static final long MAX_UPLOAD_BYTES = 100L * 1024 * 1024;
    private static final Pattern VERSIONED_ORIGINAL = Pattern.compile("/v(\\d+)\\.[^/]+$");
    private static final Pattern EXTENSION = Pattern.compile("[a-z0-9]{1,10}");
    private final SecureRandom secureRandom = new SecureRandom();
    private final AlbumRepository repository;
    private final MediaStorage mediaStorage;
    private final UploadUrlSigner uploadUrlSigner;
    private final MediaUrlSigner mediaUrlSigner;
    private final ProcessingTrigger processingTrigger;
    private final PhotoHistory history;
    private final CurrentUser currentUser;
    private final ShareAudit audit;
    /** Off until email delivery and recipient verification exist: a recipient email is only an unverified label. */
    private final boolean emailSharingEnabled;

    public AlbumController(AlbumRepository repository, MediaStorage mediaStorage, UploadUrlSigner uploadUrlSigner,
                           MediaUrlSigner mediaUrlSigner, ProcessingTrigger processingTrigger, CurrentUser currentUser) {
        this(repository, mediaStorage, uploadUrlSigner, mediaUrlSigner, processingTrigger, currentUser, false);
    }

    @Autowired
    public AlbumController(AlbumRepository repository, MediaStorage mediaStorage, UploadUrlSigner uploadUrlSigner,
                           MediaUrlSigner mediaUrlSigner, ProcessingTrigger processingTrigger, CurrentUser currentUser,
                           @Value("${spring.application.sharing.email-enabled:false}") boolean emailSharingEnabled) {
        this.emailSharingEnabled = emailSharingEnabled;
        this.repository = repository;
        this.currentUser = currentUser;
        this.audit = new ShareAudit(repository, currentUser);
        this.mediaStorage = mediaStorage;
        this.uploadUrlSigner = uploadUrlSigner;
        this.mediaUrlSigner = mediaUrlSigner;
        this.processingTrigger = processingTrigger;
        this.history = new PhotoHistory(repository, mediaStorage);
    }

    @GetMapping
    public List<AlbumResponse> listAlbums() {
        var user = currentUser.get();
        if (!user.admin()) return repository.findAll(user.library()).stream().map(album -> ownerView(album, null)).toList();
        record Owned(Album album, String owner) {}
        return repository.owners().stream()
                .flatMap(owner -> repository.findAll(owner).stream().map(album -> new Owned(album, currentUser.ownerLabel(owner))))
                .sorted(Comparator.comparing((Owned owned) -> owned.album().createdAt()).reversed())
                .map(owned -> ownerView(owned.album(), owned.owner())).toList();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public AlbumResponse createAlbum(@Valid @RequestBody CreateAlbum request) {
        var album = new Album(UUID.randomUUID(), request.name().trim(), request.description() == null ? "" : request.description().trim(), Instant.now(), List.of());
        repository.create(currentUser.library(), album);
        return ownerView(album);
    }

    /** Independent copies: deleting or editing a source album cannot change the new collection. */
    @PostMapping("/from-selection")
    @ResponseStatus(HttpStatus.CREATED)
    public AlbumResponse createFromSelection(@Valid @RequestBody CreateSelectedAlbum request) {
        if (request.items() == null || request.items().isEmpty() || request.items().size() > 100)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Select between 1 and 100 photos or videos");
        List<Photo> sources = new ArrayList<>();
        for (SelectedMedia selected : request.items().stream().distinct().toList()) {
            if (selected == null || selected.albumId() == null || selected.photoId() == null)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid media selection");
            AccessInterceptor.requireAccess(repository, currentUser.get(), selected.albumId());
            Photo photo = requirePhoto(requireAlbum(selected.albumId()), selected.photoId());
            if (photo.status() != PhotoStatus.READY)
                throw new ResponseStatusException(HttpStatus.CONFLICT, "Wait for selected items to finish processing");
            sources.add(photo);
        }
        var album = new Album(UUID.randomUUID(), request.name().trim(), request.description() == null ? "" : request.description().trim(), Instant.now(), List.of());
        repository.create(currentUser.library(), album);
        try {
            for (Photo source : sources) {
                UUID id = UUID.randomUUID();
                String relativeKey = originalKey(album.id(), id, 1, extension(source.filename(), source.contentType()));
                String key = mediaStorage.objectKey(relativeKey);
                var photo = new Photo(id, source.filename(), source.contentType(), source.size(), key, Instant.now(), source.editedAt(),
                        PhotoStatus.PROCESSING, source.width(), source.height(), source.takenAt(), null, null);
                if (!repository.addPhoto(album.id(), photo)) throw albumNotFound();
                mediaStorage.copyObject(source.objectKey(), relativeKey, source.contentType());
            }
            Album created = requireAlbum(album.id());
            for (Photo photo : created.photos()) processingTrigger.uploaded(album.id(), photo.id());
            return ownerView(requireAlbum(album.id()));
        } catch (RuntimeException e) {
            repository.delete(album.id());
            deletePrefixQuietly(album.id(), "originals/" + album.id() + "/");
            deletePrefixQuietly(album.id(), "derived/" + album.id() + "/");
            throw e;
        }
    }

    @GetMapping("/{albumId}")
    public AlbumResponse getAlbum(@PathVariable UUID albumId) { return ownerView(requireAlbum(albumId)); }

    @PatchMapping("/{albumId}")
    public AlbumResponse updateAlbum(@PathVariable UUID albumId, @RequestBody UpdateAlbum request) {
        if (request.name() != null && request.name().isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Album name cannot be blank");
        return repository.update(albumId,
                        request.name() == null ? null : request.name().trim(),
                        request.description() == null ? null : request.description().trim())
                .map(this::ownerView)
                .orElseThrow(AlbumController::albumNotFound);
    }

    @DeleteMapping("/{albumId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteAlbum(@PathVariable UUID albumId) {
        closeShares(albumId, repository.findById(albumId).or(() -> repository.findDeletedById(albumId)).orElseThrow(AlbumController::albumNotFound).name());
        var album = repository.delete(albumId).orElseThrow(AlbumController::albumNotFound);
        for (Photo photo : album.photos()) deleteKeysQuietly(albumId, photo);
        deletePrefixQuietly(albumId, "originals/" + albumId + "/");
        deletePrefixQuietly(albumId, "derived/" + albumId + "/");
        deletePrefixQuietly(albumId, "recipes/" + albumId + "/");
        deletePrefixQuietly(albumId, "replacement-uploads/" + albumId + "/");
    }

    /**
     * Step one of an upload: validates what the browser is about to send, records the photo as UPLOADING and returns a
     * URL that accepts exactly that file. The browser PUTs the bytes there, then calls {@link #completeUpload}.
     */
    @PostMapping("/{albumId}/uploads")
    @ResponseStatus(HttpStatus.CREATED)
    public UploadIntent createUpload(@PathVariable UUID albumId, @RequestBody CreateUpload request) {
        if (request.size() == null || request.size() <= 0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "File size must be greater than zero");
        if (request.size() > MAX_UPLOAD_BYTES) throw new ResponseStatusException(HttpStatus.CONTENT_TOO_LARGE, "Files can be at most 100 MB");
        String contentType = mediaType(request.contentType());
        requireAlbum(albumId);
        UUID photoId = UUID.randomUUID();
        String filename = filename(request.filename(), "media");
        String objectKey = mediaStorage.objectKey(originalKey(albumId, photoId, 1, extension(filename, contentType)));
        var photo = new Photo(photoId, filename, contentType, request.size(), objectKey, Instant.now(), null,
                PhotoStatus.UPLOADING, null, null, null, null, null);
        if (!repository.addPhoto(albumId, photo)) throw albumNotFound();
        var signed = uploadUrlSigner.presignPut(albumId, photoId, objectKey, contentType, request.size());
        return new UploadIntent(photoId, signed.url(), "PUT", signed.headers(), signed.expiresAt());
    }

    /** Presigned replacement upload; the staged object stays outside the S3 processing prefix until completion. */
    @PostMapping("/{albumId}/photos/{photoId}/replacement")
    @ResponseStatus(HttpStatus.CREATED)
    public ReplacementUploadIntent createReplacementUpload(@PathVariable UUID albumId, @PathVariable UUID photoId,
                                                            @RequestBody CreateUpload request) {
        if (request.size() == null || request.size() <= 0) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "File size must be greater than zero");
        if (request.size() > MAX_UPLOAD_BYTES) throw new ResponseStatusException(HttpStatus.CONTENT_TOO_LARGE, "Files can be at most 100 MB");
        String contentType = mediaType(request.contentType());
        if (!contentType.startsWith("image/")) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Only image files can replace a photo");

        Photo current = requirePhoto(requireAlbum(albumId), photoId);
        if (!current.contentType().startsWith("image/")) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Only photos can be edited");
        if (current.status() == PhotoStatus.UPLOADING) throw photoNotFound();

        validateRecipe(albumId, current, request.editRecipe());
        history.archive(albumId, current);
        String safeFilename = filename(request.filename(), current.filename());
        UUID uploadId = UUID.randomUUID();
        int version = nextVersion(current.objectKey());
        String stagedKey = mediaStorage.objectKey(replacementUploadKey(albumId, photoId, uploadId, safeFilename, contentType));
        var signed = uploadUrlSigner.presignPut(albumId, photoId, stagedKey, contentType, request.size());
        return new ReplacementUploadIntent(uploadId, version, signed.url(), "PUT", signed.headers(), signed.expiresAt());
    }

    /** Promotes a staged replacement to its versioned original key and lets the S3 event start processing it. */
    @PostMapping("/{albumId}/photos/{photoId}/replacement/{uploadId}/{version}/complete")
    public PhotoResponse completeReplacementUpload(@PathVariable UUID albumId, @PathVariable UUID photoId,
                                                   @PathVariable UUID uploadId, @PathVariable int version,
                                                   @RequestBody CreateUpload request) {
        if (request.size() == null || request.size() <= 0 || request.size() > MAX_UPLOAD_BYTES)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid replacement file size");
        String contentType = mediaType(request.contentType());
        if (!contentType.startsWith("image/")) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Only image files can replace a photo");

        Photo current = requirePhoto(requireAlbum(albumId), photoId);
        if (!current.contentType().startsWith("image/")) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Only photos can be edited");
        if (current.status() == PhotoStatus.UPLOADING) throw photoNotFound();
        if (nextVersion(current.objectKey()) != version) throw new ResponseStatusException(HttpStatus.CONFLICT, "The photo changed while it was being edited");

        validateRecipe(albumId, current, request.editRecipe());
        history.archive(albumId, current);
        String safeFilename = filename(request.filename(), current.filename());
        String extension = extension(safeFilename, contentType);
        String stagedKey = mediaStorage.objectKey("replacement-uploads/" + albumId + "/" + photoId + "/" + uploadId + "." + extension);
        long uploadedSize = mediaStorage.size(stagedKey)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.CONFLICT, "The replacement file has not been uploaded"));
        if (uploadedSize != request.size()) throw new ResponseStatusException(HttpStatus.CONFLICT, "The uploaded file size does not match");

        String relativeKey = originalKey(albumId, photoId, version, extension);
        String nextObjectKey = mediaStorage.objectKey(relativeKey);
        var updated = new Photo(photoId, safeFilename, contentType, request.size(), nextObjectKey, current.uploadedAt(), Instant.now(),
                PhotoStatus.PROCESSING, null, null, current.takenAt(), current.thumbnailKey(), current.displayKey());
        if (!repository.replacePhotoIfCurrent(albumId, updated, current.objectKey()))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The photo changed while it was being edited");

        try {
            if (request.editRecipe() != null) {
                try { history.saveRecipe(albumId, photoId, version, request.editRecipe()); }
                catch (IOException e) { throw new java.io.UncheckedIOException(e); }
            }
            mediaStorage.copyObject(stagedKey, relativeKey, contentType);
        } catch (RuntimeException e) {
            rollbackPhoto(albumId, current, nextObjectKey);
            deleteMediaQuietly(nextObjectKey, albumId);
            try { history.deleteRecipe(albumId, photoId, version); } catch (RuntimeException cleanup) { e.addSuppressed(cleanup); }
            throw e;
        }
        deleteMediaQuietly(stagedKey, albumId);
        processingTrigger.uploaded(albumId, photoId);
        return photoResponse(updated, ownerPath(albumId, photoId), null);
    }

    /**
     * Step two: the browser reports the PUT finished. Idempotent; on AWS the S3 event may even have let the worker
     * finish first. Only the call that moves the photo out of UPLOADING starts processing.
     */
    @PostMapping("/{albumId}/uploads/{photoId}/complete")
    public PhotoResponse completeUpload(@PathVariable UUID albumId, @PathVariable UUID photoId) {
        Photo photo = requirePhoto(requireAlbum(albumId), photoId);
        if (photo.status() == PhotoStatus.UPLOADING) {
            long stored = mediaStorage.size(photo.objectKey())
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.CONFLICT, "The file has not been uploaded yet"));
            if (stored != photo.size()) throw new ResponseStatusException(HttpStatus.CONFLICT, "The uploaded file does not have the announced size");
            var moved = repository.updatePhotoStatus(albumId, photoId, PhotoStatus.UPLOADING, PhotoStatus.PROCESSING);
            if (moved.isPresent()) {
                photo = moved.get();
                processingTrigger.uploaded(albumId, photoId);
            } else {
                photo = requirePhoto(requireAlbum(albumId), photoId);
            }
        }
        return photoResponse(photo, ownerPath(albumId, photoId), null);
    }

    /** Direct multipart upload. Deprecated: it cannot work behind Lambda (6 MB request limit); use the upload intent flow. */
    @PostMapping(value = "/{albumId}/photos", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    public PhotoResponse uploadPhoto(@PathVariable UUID albumId, @RequestParam("file") MultipartFile file) throws IOException {
        if (file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a photo to upload");
        String contentType = mediaType(file.getContentType());
        requireAlbum(albumId);
        UUID mediaId = UUID.randomUUID();
        String filename = filename(file.getOriginalFilename(), "media");
        String objectKey;
        try (InputStream input = file.getInputStream()) {
            objectKey = mediaStorage.putObject(originalKey(albumId, mediaId, 1, extension(filename, contentType)), contentType, file.getSize(), input);
        }
        var photo = new Photo(mediaId, filename, contentType, file.getSize(), objectKey, Instant.now(), null,
                PhotoStatus.PROCESSING, null, null, null, null, null);
        if (!repository.addPhoto(albumId, photo)) {
            // The album was deleted while the file was uploading.
            deleteMediaQuietly(objectKey, albumId);
            throw albumNotFound();
        }
        processingTrigger.uploaded(albumId, mediaId);
        return photoResponse(photo, ownerPath(albumId, mediaId), null);
    }

    @GetMapping("/{albumId}/photos")
    public List<PhotoResponse> listPhotos(@PathVariable UUID albumId) {
        return ownerView(requireAlbum(albumId)).photos();
    }

    @GetMapping("/{albumId}/photos/{photoId}")
    public ResponseEntity<StreamingResponseBody> getPhoto(@PathVariable UUID albumId, @PathVariable UUID photoId,
                                                          @RequestParam(required = false) String size,
                                                          @RequestParam(defaultValue = "false") boolean download) {
        Photo photo = requirePhoto(requireAlbum(albumId), photoId);
        if (photo.status() == PhotoStatus.UPLOADING) throw photoNotFound();
        return mediaResponse(photo, parseSize(size), download, ownerPath(albumId, photoId), null);
    }

    /**
     * Saves an edited photo as a new original version ({@code v{n+1}}) and keeps the earlier ones for revert, then
     * processes again. The old derivative keys stay until processing writes new ones (under {@code v{n+1}/}) and
     * deletes the old objects, so grids keep a thumbnail meanwhile.
     */
    @PutMapping(value = "/{albumId}/photos/{photoId}", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public PhotoResponse replacePhoto(@PathVariable UUID albumId, @PathVariable UUID photoId, @RequestParam("file") MultipartFile file) throws IOException {
        if (file.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a photo to upload");
        String contentType = mediaType(file.getContentType());
        if (!contentType.startsWith("image/")) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Only image files can replace a photo");
        Photo current = requirePhoto(requireAlbum(albumId), photoId);
        if (!current.contentType().startsWith("image/")) throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Only photos can be edited");
        if (current.status() == PhotoStatus.UPLOADING) throw photoNotFound();
        history.archive(albumId, current);
        String filename = filename(file.getOriginalFilename(), current.filename());
        String relativeKey = originalKey(albumId, photoId, nextVersion(current.objectKey()), extension(filename, contentType));
        String objectKey;
        try (InputStream input = file.getInputStream()) {
            objectKey = mediaStorage.putObject(relativeKey, contentType, file.getSize(), input);
        }
        var updated = new Photo(photoId, filename, contentType, file.getSize(), objectKey, current.uploadedAt(), Instant.now(),
                PhotoStatus.PROCESSING, null, null, current.takenAt(), current.thumbnailKey(), current.displayKey());
        if (!repository.replacePhotoIfCurrent(albumId, updated, current.objectKey())) {
            deleteMediaQuietly(objectKey, albumId);
            throw photoNotFound();
        }
        processingTrigger.uploaded(albumId, photoId);
        return photoResponse(updated, ownerPath(albumId, photoId), null);
    }

    /** A failed edit must restore its source without resurrecting a concurrently deleted photo. */
    boolean rollbackPhoto(UUID albumId, Photo original, String failedObjectKey) {
        if (repository.replacePhotoIfCurrent(albumId, original, failedObjectKey)) return true;
        var deleted = repository.findPhotoIncludingDeleted(albumId, original.id());
        return deleted.filter(p -> p.status() == PhotoStatus.TRASHED && p.objectKey().equals(failedObjectKey)).isPresent()
                && repository.replacePhotoIfCurrent(albumId, original.withStatus(PhotoStatus.TRASHED), failedObjectKey);
    }

    @DeleteMapping("/{albumId}/photos/{photoId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deletePhoto(@PathVariable UUID albumId, @PathVariable UUID photoId) {
        requireAlbum(albumId);
        Photo photo = repository.deletePhoto(albumId, photoId).orElseThrow(AlbumController::photoNotFound);
        deletePhotoMedia(albumId, photo);
        history.delete(albumId, photoId);
        repository.deleteMetadata(albumId, "FAVORITE#" + photoId);
    }

    @PostMapping("/{albumId}/shares")
    @ResponseStatus(HttpStatus.CREATED)
    public ShareResponse createShare(@PathVariable UUID albumId, @Valid @RequestBody CreateShare request) {
        Album album = requireAlbum(albumId);
        if (request.amount() < 1 || request.amount() > 365) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Duration must be between 1 and 365");
        ChronoUnit unit = switch (request.unit()) {
            case HOURS -> ChronoUnit.HOURS;
            case DAYS -> ChronoUnit.DAYS;
            case WEEKS -> ChronoUnit.WEEKS;
            case MONTHS -> ChronoUnit.MONTHS;
            case YEARS -> ChronoUnit.YEARS;
        };
        Instant expiresAt = ZonedDateTime.now(ZoneOffset.UTC).plus(request.amount(), unit).toInstant();
        byte[] tokenBytes = new byte[32]; secureRandom.nextBytes(tokenBytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(tokenBytes);
        ShareDetails details = shareDetails(request.label(), request.recipient(), "");
        // Logged first, so that no working link can be missing from the log.
        audit.record(ShareAudit.Action.CREATED, albumId, album.name(), token, expiresAt, details.label(), details.recipient(), null);
        repository.putMetadata(albumId, "SHARE#" + token, PhotoHistory.JSON.writeValueAsString(details));
        repository.saveShare(token, new Share(albumId, expiresAt));
        ShareResponse response = new ShareResponse(token, expiresAt, details.label(), details.recipient());
        rememberShare(albumId, response, null);
        return response;
    }

    /** Active links, soonest expiry first. Recipient emails label invitations; links remain bearer links. */
    @GetMapping("/{albumId}/shares")
    public List<ShareResponse> listShares(@PathVariable UUID albumId) {
        requireAlbum(albumId);
        Instant now = Instant.now();
        return repository.listShares(albumId).stream()
                .filter(s -> s.expiresAt().isAfter(now))
                .sorted(Comparator.comparing(ShareSummary::expiresAt))
                .map(s -> shareResponse(albumId, s.token(), s.expiresAt()))
                .toList();
    }

    /** Owner-only history is album metadata, independent of the expiring access tokens. */
    @GetMapping("/{albumId}/shares/history")
    public List<ShareHistoryResponse> shareHistory(@PathVariable UUID albumId) {
        requireAlbum(albumId);
        return storedShares(albumId);
    }

    /** Also works while the album is deleted but recoverable. */
    List<ShareHistoryResponse> storedShares(UUID albumId) {
        Map<String, ShareHistoryResponse> entries = new HashMap<>();
        repository.listMetadata(albumId, "SHARE_HISTORY#").values().forEach(json -> {
            ShareHistoryResponse entry = PhotoHistory.JSON.readValue(json, ShareHistoryResponse.class);
            entries.put(entry.token(), entry);
        });
        // Include links created before history was introduced, while their token rows still exist.
        for (ShareSummary summary : repository.listShares(albumId)) {
            ShareResponse link = shareResponse(albumId, summary.token(), summary.expiresAt());
            entries.put(link.token(), new ShareHistoryResponse(link.token(), link.expiresAt(), link.label(), link.recipient(), null));
        }
        return entries.values().stream()
                .sorted(Comparator.comparing(ShareHistoryResponse::expiresAt).reversed().thenComparing(ShareHistoryResponse::token))
                .toList();
    }

    /** Before an album goes to the trash or is removed for good: ends its links and logs what the album knows about them. */
    void closeShares(UUID albumId, String albumName) {
        Instant now = Instant.now();
        for (var link : storedShares(albumId)) {
            importShare(albumId, albumName, link);
            if (link.revokedAt() != null || !link.expiresAt().isAfter(now)) continue;
            audit.record(ShareAudit.Action.ALBUM_DELETED, albumId, albumName, link.token(), link.expiresAt(), link.label(), link.recipient(), now);
            rememberShare(albumId, new ShareResponse(link.token(), link.expiresAt(), link.label(), link.recipient()), now);
        }
        for (var share : repository.listShares(albumId)) {
            repository.deleteShare(share.token());
            repository.deleteMetadata(albumId, "SHARE#" + share.token());
        }
    }

    /** Copies a link from before the log existed into it, once. */
    private void importShare(UUID albumId, String albumName, ShareHistoryResponse link) {
        if (!audit.knows(albumId, link.token()))
            audit.record(ShareAudit.Action.IMPORTED, albumId, albumName, link.token(), link.expiresAt(), link.label(), link.recipient(), link.revokedAt());
    }

    private void rememberShare(UUID albumId, ShareResponse link, Instant revokedAt) {
        repository.putMetadata(albumId, "SHARE_HISTORY#" + link.token(), PhotoHistory.JSON.writeValueAsString(
                new ShareHistoryResponse(link.token(), link.expiresAt(), link.label(), link.recipient(), revokedAt)));
    }

    @DeleteMapping("/{albumId}/shares/{token}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revokeShare(@PathVariable UUID albumId, @PathVariable String token) {
        Album album = requireAlbum(albumId);
        Share current = repository.findShare(token).filter(s -> s.albumId().equals(albumId)).orElseThrow(AlbumController::shareNotFound);
        ShareResponse link = shareResponse(albumId, token, current.expiresAt());
        Instant now = Instant.now();
        audit.record(ShareAudit.Action.REVOKED, albumId, album.name(), token, link.expiresAt(), link.label(), link.recipient(), now);
        rememberShare(albumId, link, now);
        repository.deleteShare(token);
        repository.deleteMetadata(albumId, "SHARE#" + token);
    }

    /**
     * A null recipient keeps {@code storedRecipient}. While email sharing is off, setting a recipient is refused; links
     * that already carry one keep working as ordinary bearer links, since the email was never checked on access.
     */
    private ShareDetails shareDetails(String label, String recipient, String storedRecipient) {
        if (recipient != null && !recipient.isBlank() && !emailSharingEnabled)
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Sharing by email is not available yet. Share a link instead.");
        String name = label == null ? "" : label.trim(), email = recipient == null ? storedRecipient : recipient.trim();
        if (name.length() > 90 || email.length() > 254 || (!email.isEmpty() && !email.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use a label up to 90 characters and a valid recipient email");
        return new ShareDetails(name, email);
    }
    private ShareResponse shareResponse(UUID albumId, String token, Instant expiry) {
        ShareDetails details = repository.getMetadata(albumId, "SHARE#" + token).map(json -> PhotoHistory.JSON.readValue(json, ShareDetails.class)).orElse(new ShareDetails("", ""));
        return new ShareResponse(token, expiry, details.label(), details.recipient());
    }
    @PatchMapping("/{albumId}/shares/{token}")
    public ShareResponse updateShare(@PathVariable UUID albumId, @PathVariable String token, @Valid @RequestBody UpdateShare request) {
        Album album = requireAlbum(albumId);
        Share current = repository.findShare(token).filter(v -> v.albumId().equals(albumId)).orElseThrow(AlbumController::shareNotFound);
        if (!current.expiresAt().isAfter(Instant.now())) throw new ResponseStatusException(HttpStatus.GONE, "This link expired. Create a new link.");
        if (request.expiresAt() == null || !request.expiresAt().isAfter(Instant.now()) || request.expiresAt().isAfter(Instant.now().plus(Duration.ofDays(3650))))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a future expiry within 10 years");
        ShareResponse previous = shareResponse(albumId, token, current.expiresAt());
        ShareDetails details = shareDetails(request.label(), request.recipient(), previous.recipient());
        importShare(albumId, album.name(), new ShareHistoryResponse(token, previous.expiresAt(), previous.label(), previous.recipient(), null));
        audit.record(ShareAudit.Action.UPDATED, albumId, album.name(), token, request.expiresAt(), details.label(), details.recipient(), null);
        repository.putMetadata(albumId, "SHARE#" + token, PhotoHistory.JSON.writeValueAsString(details));
        repository.saveShare(token, new Share(albumId, request.expiresAt()));
        ShareResponse response = shareResponse(albumId, token, request.expiresAt());
        rememberShare(albumId, response, null);
        return response;
    }

    /** A shared album shows only photos that finished uploading and passed processing; URLs expire with the link. */
    public AlbumResponse sharedAlbum(String token) {
        var shared = requireSharedAlbum(token);
        Album album = shared.album();
        var photos = album.photos().stream().filter(AlbumController::sharedVisible)
                .map(p -> photoResponse(p, sharedPath(token, p.id()), sharedMediaExpiry(shared.expiresAt()))).toList();
        return new AlbumResponse(album.id(), album.name(), album.description(), album.createdAt(), photos, null, CreativeController.presentation(repository, album.id()), AlbumOrganizationController.photoOrder(repository, album), null);
    }

    public Instant sharedStatus(String token) { return requireSharedAlbum(token).expiresAt(); }

    /** Revoked links cannot issue new URLs; existing CDN/S3 URLs live for at most five more minutes. */
    private static Instant sharedMediaExpiry(Instant expiresAt) {
        Instant limit = Instant.now().plus(Duration.ofMinutes(5));
        return expiresAt.isBefore(limit) ? expiresAt : limit;
    }

    public ResponseEntity<StreamingResponseBody> getSharedPhoto(String token, UUID photoId, String size, boolean download) {
        MediaSize mediaSize = parseSize(size);
        var shared = requireSharedAlbum(token);
        Photo photo = requirePhoto(shared.album(), photoId);
        if (!sharedVisible(photo)) throw photoNotFound();
        return mediaResponse(photo, mediaSize, download, sharedPath(token, photoId), sharedMediaExpiry(shared.expiresAt()));
    }

    private void validateRecipe(UUID albumId, Photo current, Map<String, Object> recipe) {
        if (recipe == null) return;
        if (!(recipe.get("baseVersion") instanceof Number n) || !history.versions(albumId, current).containsKey(n.intValue()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The edit source is unavailable");
        if (PhotoHistory.JSON.writeValueAsBytes(recipe).length > 2_000_000)
            throw new ResponseStatusException(HttpStatus.CONTENT_TOO_LARGE, "The edit recipe is too large");
    }

    /* ---------- responses ---------- */

    /** Owner view: hides uploads whose intent expired and removes them, so abandoned uploads never pile up. */
    private AlbumResponse ownerView(Album album) {
        return ownerView(album, currentUser.get().admin() ? repository.ownerOf(album.id()).map(currentUser::ownerLabel).orElse(null) : null);
    }

    private AlbumResponse ownerView(Album album, String owner) {
        Instant now = Instant.now();
        List<PhotoResponse> photos = new ArrayList<>();
        var favorites = repository.listMetadata(album.id(), "FAVORITE#");
        for (Photo photo : album.photos()) {
            if (photo.status() == PhotoStatus.UPLOADING && !photo.uploadExpiresAt().isAfter(now)) discardStaleUpload(album.id(), photo);
            else photos.add(photoResponse(photo, ownerPath(album.id(), photo.id()), null).withFavorite(favorites.containsKey("FAVORITE#" + photo.id())));
        }
        return new AlbumResponse(album.id(), album.name(), album.description(), album.createdAt(), photos, listShares(album.id()), CreativeController.presentation(repository, album.id()), AlbumOrganizationController.photoOrder(repository, album), owner);
    }

    private PhotoResponse photoResponse(Photo p, String apiPath, Instant notAfter) {
        // Nothing to load until the upload completes.
        MediaUrls urls = p.status() == PhotoStatus.UPLOADING ? null : new MediaUrls(
                mediaUrl(p, MediaSize.THUMBNAIL, apiPath, notAfter),
                mediaUrl(p, MediaSize.DISPLAY, apiPath, notAfter),
                mediaUrl(p, MediaSize.ORIGINAL, apiPath, notAfter),
                mediaUrlSigner.downloadUrl(p, apiPath, notAfter));
        return new PhotoResponse(p.id(), p.filename(), p.contentType(), p.size(), p.uploadedAt(), p.editedAt(), p.status(),
                p.width(), p.height(), p.takenAt(), urls, PhotoHistory.version(p));
    }

    String mediaUrl(Photo photo, MediaSize size, String apiPath, Instant notAfter) {
        return mediaUrlSigner.url(photo, size, size.key(photo), apiPath, notAfter);
    }

    /**
     * Redirects to the signed URL when media is served outside the API; otherwise streams, falling back to the original.
     * {@code download} always means the original, saved under the photo's filename.
     */
    ResponseEntity<StreamingResponseBody> mediaResponse(Photo photo, MediaSize size, boolean download, String apiPath, Instant notAfter) {
        if (download) size = MediaSize.ORIGINAL;
        String key = size.key(photo);
        if (mediaUrlSigner.redirects()) {
            String url = download ? mediaUrlSigner.downloadUrl(photo, apiPath, notAfter) : mediaUrlSigner.url(photo, size, key, apiPath, notAfter);
            return ResponseEntity.status(HttpStatus.FOUND).location(URI.create(url)).cacheControl(CacheControl.noStore()).build();
        }
        Optional<Long> length = mediaStorage.size(key);
        if (length.isEmpty() && !key.equals(photo.objectKey())) length = mediaStorage.size(key = photo.objectKey());
        if (length.isEmpty()) throw photoNotFound();
        String objectKey = key;
        StreamingResponseBody body = output -> {
            try (InputStream input = mediaStorage.open(objectKey)) { input.transferTo(output); }
        };
        String contentType = objectKey.equals(photo.objectKey()) ? photo.contentType() : derivativeContentType(objectKey, photo.contentType());
        var response = ResponseEntity.ok().contentType(MediaType.parseMediaType(contentType)).contentLength(length.get());
        if (download) response.header(org.springframework.http.HttpHeaders.CONTENT_DISPOSITION, MediaUrlSigner.attachment(photo));
        return response.body(body);
    }

    private static String derivativeContentType(String key, String fallback) {
        String lower = key.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".avif")) return "image/avif";
        return fallback;
    }

    private static boolean sharedVisible(Photo photo) {
        return photo.status() == PhotoStatus.READY || photo.status() == PhotoStatus.PROCESSING;
    }

    private static String ownerPath(UUID albumId, UUID photoId) { return "/api/albums/" + albumId + "/photos/" + photoId; }

    private static String sharedPath(String token, UUID photoId) { return "/api/shared/" + token + "/photos/" + photoId; }

    private static MediaSize parseSize(String size) {
        try { return MediaSize.parse(size); }
        catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); }
    }

    /* ---------- validation and keys ---------- */

    /** Normalised image/* or video/* type without parameters. SVG is refused: it can carry scripts. */
    private static String mediaType(String value) {
        MediaType type;
        try { type = MediaType.parseMediaType(value == null ? "" : value); }
        catch (InvalidMediaTypeException e) { throw unsupportedType(); }
        String result = type.getType() + "/" + type.getSubtype();
        if (type.isWildcardSubtype() || !(type.getType().equals("image") || type.getType().equals("video")) || result.equals("image/svg+xml"))
            throw unsupportedType();
        return result;
    }

    private static ResponseStatusException unsupportedType() {
        return new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Only image and video files are supported");
    }

    /** The last path segment of a client-supplied name (some browsers send full paths), at most 255 characters. */
    private static String filename(String value, String fallback) {
        if (value == null) return fallback;
        String name = value.substring(Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1).strip();
        if (name.isEmpty()) return fallback;
        return name.length() > 255 ? name.substring(0, 255) : name;
    }

    public static String extension(String filename, String contentType) {
        int dot = filename.lastIndexOf('.');
        if (dot >= 0) {
            String ext = filename.substring(dot + 1).toLowerCase(Locale.ROOT);
            if (EXTENSION.matcher(ext).matches()) return ext;
        }
        String subtype = contentType.substring(contentType.indexOf('/') + 1);
        return switch (subtype) {
            case "jpeg" -> "jpg";
            case "quicktime" -> "mov";
            case "x-matroska" -> "mkv";
            default -> EXTENSION.matcher(subtype).matches() ? subtype : "bin";
        };
    }

    /**
     * Relative key of an original: {@code originals/{albumId}/{photoId}/v{n}.{ext}}. The processing worker parses album
     * and photo id from this layout, so keep it stable.
     */
    public static String originalKey(UUID albumId, UUID photoId, int version, String extension) {
        return "originals/" + albumId + "/" + photoId + "/v" + version + "." + extension;
    }

    private static String replacementUploadKey(UUID albumId, UUID photoId, UUID uploadId, String filename, String contentType) {
        return "replacement-uploads/" + albumId + "/" + photoId + "/" + uploadId + "." + extension(filename, contentType);
    }

    /** The version after the given original; keys from before versioning count as version 1. */
    public static int nextVersion(String objectKey) {
        var matcher = VERSIONED_ORIGINAL.matcher(objectKey);
        return matcher.find() ? Integer.parseInt(matcher.group(1)) + 1 : 2;
    }

    /* ---------- clean-up ---------- */

    /** Claims the stale upload first (UPLOADING to FAILED), so a completion racing with this clean-up wins. */
    private void discardStaleUpload(UUID albumId, Photo photo) {
        try {
            if (repository.updatePhotoStatus(albumId, photo.id(), PhotoStatus.UPLOADING, PhotoStatus.FAILED).isEmpty()) return;
            repository.deletePhoto(albumId, photo.id()).ifPresent(deleted -> deletePhotoMedia(albumId, deleted));
        } catch (RuntimeException e) {
            log.warn("Could not discard stale upload {} in album {}", photo.id(), albumId, e);
        }
    }

    /** All versions of the original and all derivatives. */
    void deletePhotoMedia(UUID albumId, Photo photo) {
        deleteKeysQuietly(albumId, photo);
        deletePrefixQuietly(albumId, "originals/" + albumId + "/" + photo.id() + "/");
        deletePrefixQuietly(albumId, "derived/" + albumId + "/" + photo.id() + "/");
        deletePrefixQuietly(albumId, "replacement-uploads/" + albumId + "/" + photo.id() + "/");
    }

    /** Keys the record knows about; covers objects stored outside the current layout. */
    private void deleteKeysQuietly(UUID albumId, Photo photo) {
        for (String key : new String[]{photo.objectKey(), photo.thumbnailKey(), photo.displayKey()})
            if (key != null) deleteMediaQuietly(key, albumId);
    }

    private void deletePrefixQuietly(UUID albumId, String relativePrefix) {
        try { mediaStorage.deletePrefix(mediaStorage.objectKey(relativePrefix)); }
        catch (RuntimeException e) { log.warn("Could not delete media under {} for album {}", relativePrefix, albumId, e); }
    }

    private void deleteMediaQuietly(String objectKey, UUID albumId) {
        try { mediaStorage.delete(objectKey); }
        catch (RuntimeException e) { log.warn("Could not delete media object {} for album {}", objectKey, albumId, e); }
    }

    private record SharedAlbum(Album album, Instant expiresAt) {}

    private SharedAlbum requireSharedAlbum(String token) {
        var share = repository.findShare(token).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Share link not found"));
        if (!share.expiresAt().isAfter(Instant.now())) {
            repository.deleteShare(token);
            throw new ResponseStatusException(HttpStatus.GONE, "This share link has expired");
        }
        var album = repository.findById(share.albumId()).orElseThrow(() -> {
            // The album was deleted; the link can never work again.
            repository.deleteShare(token);
            return new ResponseStatusException(HttpStatus.NOT_FOUND, "Share link not found");
        });
        return new SharedAlbum(album, share.expiresAt());
    }

    private Album requireAlbum(UUID id) {
        return repository.findById(id).orElseThrow(AlbumController::albumNotFound);
    }

    private static Photo requirePhoto(Album album, UUID id) {
        return album.photos().stream().filter(p -> p.id().equals(id)).findFirst().orElseThrow(AlbumController::photoNotFound);
    }

    private static ResponseStatusException albumNotFound() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Album not found");
    }

    private static ResponseStatusException photoNotFound() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Photo not found");
    }

    private static ResponseStatusException shareNotFound() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Share link not found");
    }

    public record CreateAlbum(@NotBlank String name, String description) {}
    public record SelectedMedia(UUID albumId, UUID photoId) {}
    public record CreateSelectedAlbum(@NotBlank String name, String description, List<SelectedMedia> items) {}
    public record UpdateAlbum(String name, String description) {}
    public enum DurationUnit { HOURS, DAYS, WEEKS, MONTHS, YEARS }
    public record CreateShare(@jakarta.validation.constraints.Min(1) int amount, @jakarta.validation.constraints.NotNull DurationUnit unit, String label, String recipient) {
        public CreateShare(int amount, DurationUnit unit) { this(amount, unit, "", ""); }
    }
    public record ShareDetails(String label, String recipient) {}
    public record UpdateShare(Instant expiresAt, String label, String recipient) {}
    public record Share(UUID albumId, Instant expiresAt) {}
    public record ShareResponse(String token, Instant expiresAt, String label, String recipient) {
        public ShareResponse(String token, Instant expiresAt) { this(token, expiresAt, "", ""); }
    }
    public record ShareHistoryResponse(String token, Instant expiresAt, String label, String recipient, Instant revokedAt) {}
    /** A share link as the repository lists it; unlike {@link Share} it carries its own token. */
    public record ShareSummary(String token, UUID albumId, Instant expiresAt) {}
    public record CreateUpload(String filename, String contentType, Long size, Map<String, Object> editRecipe) {
        public CreateUpload(String filename, String contentType, Long size) { this(filename, contentType, size, null); }
    }
    /** Where and how to PUT the file: send {@code headers} exactly; the URL stops working at {@code expiresAt}. */
    public record UploadIntent(UUID photoId, String uploadUrl, String method, Map<String, String> headers, Instant expiresAt) {}
    public record ReplacementUploadIntent(UUID uploadId, int version, String uploadUrl, String method,
                                          Map<String, String> headers, Instant expiresAt) {}
    /** An album as the API returns it. {@code owner} is set only for an admin looking at someone else's album. */
    public record AlbumResponse(UUID id, String name, String description, Instant createdAt, List<PhotoResponse> photos, List<ShareResponse> shares, CreativeController.Presentation presentation, List<UUID> photoOrder, String owner) {
        public AlbumResponse(UUID id, String name, String description, Instant createdAt, List<PhotoResponse> photos, List<ShareResponse> shares, CreativeController.Presentation presentation) {
            this(id, name, description, createdAt, photos, shares, presentation, List.of(), null);
        }
        public AlbumResponse(UUID id, String name, String description, Instant createdAt, List<PhotoResponse> photos, List<ShareResponse> shares) {
            this(id, name, description, createdAt, photos, shares, null);
        }
        public AlbumResponse(UUID id, String name, String description, Instant createdAt, List<PhotoResponse> photos) {
            this(id, name, description, createdAt, photos, null, null);
        }
    }
    /** A photo as the API returns it: no storage keys, but URLs to load it ({@code urls} is null while UPLOADING). */
    public record PhotoResponse(UUID id, String filename, String contentType, long size, Instant uploadedAt, Instant editedAt,
                                PhotoStatus status, Integer width, Integer height, Instant takenAt, MediaUrls urls, int version, boolean favorite) {
        public PhotoResponse(UUID id, String filename, String contentType, long size, Instant uploadedAt, Instant editedAt,
                             PhotoStatus status, Integer width, Integer height, Instant takenAt, MediaUrls urls, int version) {
            this(id, filename, contentType, size, uploadedAt, editedAt, status, width, height, takenAt, urls, version, false);
        }
        public PhotoResponse withFavorite(boolean value) {
            return new PhotoResponse(id, filename, contentType, size, uploadedAt, editedAt, status, width, height, takenAt, urls, version, value);
        }
    }
    public record Album(UUID id, String name, String description, Instant createdAt, List<Photo> photos) {
        public Album withoutObjectKey() {
            return new Album(id, name, description, createdAt, photos.stream().map(Photo::withoutObjectKey).toList());
        }
    }
    /** Lifecycle of a photo: presigned upload pending, derivatives being generated, usable, or rejected. */
    public enum PhotoStatus { UPLOADING, PROCESSING, READY, FAILED, TRASHED, PURGING }

    /**
     * A photo or video. {@code objectKey}, {@code thumbnailKey} and {@code displayKey} are storage keys and never
     * leave the API. {@code width}, {@code height} and {@code takenAt} come from the file's metadata once processed.
     */
    public record Photo(UUID id, String filename, String contentType, long size, String objectKey, Instant uploadedAt, Instant editedAt,
                        PhotoStatus status, Integer width, Integer height, Instant takenAt, String thumbnailKey, String displayKey) {
        /** How long an UPLOADING photo waits for its upload to complete before it is hidden and removed. */
        public static final Duration UPLOAD_WINDOW = Duration.ofHours(1);

        public Photo {
            if (status == null) status = PhotoStatus.READY;
        }

        /** A ready photo without metadata or derivatives, as created by a direct upload. */
        public Photo(UUID id, String filename, String contentType, long size, String objectKey, Instant uploadedAt, Instant editedAt) {
            this(id, filename, contentType, size, objectKey, uploadedAt, editedAt, PhotoStatus.READY, null, null, null, null, null);
        }

        /** When an UPLOADING photo counts as abandoned. */
        public Instant uploadExpiresAt() { return uploadedAt.plus(UPLOAD_WINDOW); }

        public Photo withoutObjectKey() {
            return new Photo(id, filename, contentType, size, null, uploadedAt, editedAt, status, width, height, takenAt, null, null);
        }

        public Photo withStatus(PhotoStatus newStatus) {
            return new Photo(id, filename, contentType, size, objectKey, uploadedAt, editedAt, newStatus, width, height, takenAt, thumbnailKey, displayKey);
        }

        public Photo withMetadata(Integer newWidth, Integer newHeight, Instant newTakenAt) {
            return new Photo(id, filename, contentType, size, objectKey, uploadedAt, editedAt, status, newWidth, newHeight, newTakenAt, thumbnailKey, displayKey);
        }

        public Photo withDerivatives(String newThumbnailKey, String newDisplayKey) {
            return new Photo(id, filename, contentType, size, objectKey, uploadedAt, editedAt, status, width, height, takenAt, newThumbnailKey, newDisplayKey);
        }
    }
}
