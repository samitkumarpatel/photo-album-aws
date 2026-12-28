package net.samitkumar.photo_album_aws.controller;

import net.samitkumar.photo_album_aws.MediaStorage;
import net.samitkumar.photo_album_aws.PhotoHistory;
import net.samitkumar.photo_album_aws.controller.AlbumController.*;
import net.samitkumar.photo_album_aws.processing.ProcessingTrigger;
import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import net.samitkumar.photo_album_aws.users.AccessInterceptor;
import net.samitkumar.photo_album_aws.users.CurrentUser;
import net.samitkumar.photo_album_aws.media.MediaSize;
import org.springframework.http.ResponseEntity;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;

/** Additive album operations. Existing permanent-delete and editing endpoints keep their contracts. */
@RestController
@RequestMapping("/api")
public class AlbumOrganizationController {
    private final AlbumRepository repository;
    private final MediaStorage storage;
    private final AlbumController albums;
    private final ProcessingTrigger processing;
    private final PhotoHistory history;
    private final CurrentUser currentUser;

    public AlbumOrganizationController(AlbumRepository repository, MediaStorage storage, AlbumController albums, ProcessingTrigger processing, CurrentUser currentUser) {
        this.currentUser = currentUser;
        this.repository = repository; this.storage = storage; this.albums = albums; this.processing = processing;
        history = new PhotoHistory(repository, storage);
    }

    private Album album(UUID id) { return repository.findById(id).orElseThrow(() -> error(HttpStatus.NOT_FOUND, "Album not found")); }
    private Photo photo(UUID albumId, UUID id) {
        return album(albumId).photos().stream().filter(p -> p.id().equals(id)).findFirst().orElseThrow(() -> error(HttpStatus.NOT_FOUND, "Photo not found"));
    }
    private static ResponseStatusException error(HttpStatus status, String message) { return new ResponseStatusException(status, message); }

    @PutMapping("/albums/{albumId}/photos/{photoId}/favorite")
    public FavoriteRequest favorite(@PathVariable UUID albumId, @PathVariable UUID photoId, @RequestBody FavoriteRequest request) {
        photo(albumId, photoId);
        if (request.favorite() == null) throw error(HttpStatus.BAD_REQUEST, "Choose a favorite state");
        if (request.favorite()) repository.putMetadata(albumId, "FAVORITE#" + photoId, "true");
        else repository.deleteMetadata(albumId, "FAVORITE#" + photoId);
        return request;
    }

    public static List<UUID> photoOrder(AlbumRepository repository, Album album) {
        var existing = new HashSet<>(album.photos().stream().map(Photo::id).toList());
        return repository.getMetadata(album.id(), "ORDER").map(json -> Arrays.stream(PhotoHistory.JSON.readValue(json, UUID[].class))
                .filter(existing::contains).distinct().toList()).orElse(List.of());
    }

    @PutMapping("/albums/{albumId}/order")
    public OrderRequest order(@PathVariable UUID albumId, @RequestBody OrderRequest request) {
        var ids = album(albumId).photos().stream().map(Photo::id).collect(java.util.stream.Collectors.toSet());
        if (request.photoIds() == null || request.photoIds().stream().anyMatch(Objects::isNull) || request.photoIds().size() != ids.size()
                || !new HashSet<>(request.photoIds()).equals(ids)) throw error(HttpStatus.CONFLICT, "The album changed. Reload before arranging photos.");
        repository.putMetadata(albumId, "ORDER", PhotoHistory.JSON.writeValueAsString(request.photoIds()));
        return request;
    }

    @PostMapping("/albums/{albumId}/photos/{photoId}/trash")
    public TrashView trashPhoto(@PathVariable UUID albumId, @PathVariable UUID photoId) {
        Album album = album(albumId); Photo photo = photo(albumId, photoId);
        // Pending upload cleanup stays permanent: no complete original exists to restore.
        if (photo.status() == PhotoStatus.UPLOADING) throw error(HttpStatus.CONFLICT, "Cancel this upload before deleting it.");
        var entry = new TrashEntry(UUID.randomUUID(), albumId, photoId, album.name(), photo.filename(), "photo", 1,
                photo.status(), Instant.now(), Instant.now().plus(30, ChronoUnit.DAYS));
        String owner = ownerOf(albumId);
        repository.putTrash(owner, entry.id().toString(), PhotoHistory.JSON.writeValueAsString(entry));
        if (repository.updatePhotoStatus(albumId, photoId, photo.status(), PhotoStatus.TRASHED).isEmpty()) {
            repository.deleteTrash(owner, entry.id().toString()); throw error(HttpStatus.CONFLICT, "The photo changed. Try again.");
        }
        return view(new Deleted(owner, entry));
    }

    @PostMapping("/albums/{albumId}/trash")
    public TrashView trashAlbum(@PathVariable UUID albumId) {
        Album album = album(albumId);
        var entry = new TrashEntry(UUID.randomUUID(), albumId, null, album.name(), album.name(), "album", album.photos().size(),
                null, Instant.now(), Instant.now().plus(30, ChronoUnit.DAYS));
        String owner = ownerOf(albumId);
        repository.putTrash(owner, entry.id().toString(), PhotoHistory.JSON.writeValueAsString(entry));
        if (!repository.setAlbumDeleted(albumId, false, true)) {
            repository.deleteTrash(owner, entry.id().toString()); throw error(HttpStatus.CONFLICT, "The album changed. Try again.");
        }
        revokeLinks(albumId);
        return view(new Deleted(owner, entry));
    }

    private void revokeLinks(UUID albumId) {
        for (var share : repository.listShares(albumId)) {
            repository.deleteShare(share.token()); repository.deleteMetadata(albumId, "SHARE#" + share.token());
        }
    }

    /** Deleted items stay with the album's owner, so the owner can restore what an admin deleted. */
    private record Deleted(String owner, TrashEntry entry) {}
    private String ownerOf(UUID albumId) { return repository.ownerOf(albumId).orElseThrow(() -> error(HttpStatus.NOT_FOUND, "Album not found")); }

    /** The libraries whose deleted items the caller may manage. */
    private Collection<String> libraries() {
        var user = currentUser.get();
        return user.admin() ? repository.owners() : List.of(user.library());
    }
    private List<Deleted> entries(String owner, String prefix) {
        return repository.listTrash(owner, prefix).values().stream().map(json -> new Deleted(owner, PhotoHistory.JSON.readValue(json, TrashEntry.class))).toList();
    }
    private boolean isDeleted(TrashEntry entry) {
        return entry.photoId() == null ? repository.findDeletedById(entry.albumId()).isPresent()
                : repository.findPhotoIncludingDeleted(entry.albumId(), entry.photoId()).map(p -> p.status() == PhotoStatus.TRASHED || p.status() == PhotoStatus.PURGING).orElse(false);
    }

    @GetMapping("/trash")
    public List<TrashView> trash() {
        // Lambda has no persistent scheduler. Reclaim expired entries when trash is accessed;
        // keep tombstones until media deletion succeeds so transient storage errors can be retried.
        var entries = libraries().stream().flatMap(owner -> entries(owner, "").stream()).toList();
        for (var deleted : entries) if (!deleted.entry().expiresAt().isAfter(Instant.now())) purgeEntry(deleted);
        return entries.stream().filter(d -> d.entry().expiresAt().isAfter(Instant.now())).filter(d -> isDeleted(d.entry()))
                .sorted(Comparator.comparing((Deleted d) -> d.entry().deletedAt()).reversed()).map(this::view).toList();
    }

    private Deleted deleted(UUID id) {
        return libraries().stream().flatMap(owner -> entries(owner, id.toString()).stream()).findFirst()
                .orElseThrow(() -> error(HttpStatus.NOT_FOUND, "Deleted item not found"));
    }
    private TrashView view(Deleted deleted) {
        var entry = deleted.entry();
        String preview = entry.expiresAt().isAfter(Instant.now()) ? previewPhoto(entry)
                .map(p -> albums.mediaUrl(p, MediaSize.THUMBNAIL, previewPath(entry), entry.expiresAt())).orElse(null) : null;
        return new TrashView(entry.id(), entry.albumId(), entry.photoId(), entry.albumName(), entry.name(), entry.kind(), entry.count(), entry.deletedAt(), entry.expiresAt(), preview, currentUser.ownerLabel(deleted.owner()));
    }

    private static String previewPath(TrashEntry entry) { return "/api/trash/" + entry.id() + "/preview"; }

    private static boolean hasPreview(Photo photo) {
        // Videos without a generated poster must not be sent to an image element.
        return photo.status() != PhotoStatus.PURGING && photo.status() != PhotoStatus.UPLOADING
                && (!photo.contentType().startsWith("video/") || photo.thumbnailKey() != null || photo.displayKey() != null);
    }

    private Optional<Photo> previewPhoto(TrashEntry entry) {
        if (entry.photoId() != null) return repository.findPhotoIncludingDeleted(entry.albumId(), entry.photoId())
                .filter(p -> p.status() == PhotoStatus.TRASHED).filter(AlbumOrganizationController::hasPreview);
        return repository.findDeletedById(entry.albumId()).flatMap(album -> {
            UUID cover = CreativeController.presentation(repository, entry.albumId()).coverPhotoId();
            var candidates = album.photos().stream().filter(p -> p.status() != PhotoStatus.TRASHED).filter(AlbumOrganizationController::hasPreview).toList();
            return candidates.stream().filter(p -> p.id().equals(cover)).findFirst().or(() -> candidates.stream().findFirst());
        });
    }

    @GetMapping("/trash/{id}/preview")
    public ResponseEntity<StreamingResponseBody> preview(@PathVariable UUID id) {
        var entry = deleted(id).entry();
        if (!entry.expiresAt().isAfter(Instant.now())) throw error(HttpStatus.GONE, "The recovery period has expired");
        Photo photo = previewPhoto(entry).orElseThrow(() -> error(HttpStatus.NOT_FOUND, "Preview unavailable"));
        return albums.mediaResponse(photo, MediaSize.THUMBNAIL, false, previewPath(entry), entry.expiresAt());
    }

    @PostMapping("/trash/{id}/restore")
    public TrashView restore(@PathVariable UUID id) {
        var deleted = deleted(id);
        var entry = deleted.entry();
        if (!entry.expiresAt().isAfter(Instant.now())) { purgeEntry(deleted); throw error(HttpStatus.GONE, "The recovery period has expired"); }
        if (entry.photoId() == null) {
            revokeLinks(entry.albumId()); // never reactivate a link that survived a failed revocation
            if (!repository.setAlbumDeleted(entry.albumId(), true, false)) throw error(HttpStatus.CONFLICT, "The album is no longer recoverable. Permanent deletion may have started.");
            for (Photo photo : album(entry.albumId()).photos()) if (photo.status() == PhotoStatus.PROCESSING) processing.uploaded(entry.albumId(), photo.id());
        } else {
            if (repository.findDeletedById(entry.albumId()).isPresent()) throw error(HttpStatus.CONFLICT, "Restore the album first, then restore this photo.");
            album(entry.albumId());
            if (repository.updatePhotoStatus(entry.albumId(), entry.photoId(), PhotoStatus.TRASHED, entry.status()).isEmpty())
                throw error(HttpStatus.CONFLICT, "The photo is no longer deleted");
            if (entry.status() == PhotoStatus.PROCESSING) processing.uploaded(entry.albumId(), entry.photoId());
        }
        repository.deleteTrash(deleted.owner(), id.toString());
        return view(deleted);
    }

    @DeleteMapping("/trash/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void purge(@PathVariable UUID id) { purgeEntry(deleted(id)); }

    private void purgeEntry(Deleted deleted) {
        var entry = deleted.entry();
        if (entry.photoId() == null) {
            var removed = repository.findDeletedById(entry.albumId());
            if (removed.isPresent()) {
                if (!repository.setAlbumDeleted(entry.albumId(), true, true)) throw error(HttpStatus.CONFLICT, "The album is no longer deleted");
                // Delete canonical folders in batches rather than issuing several
                // list/delete calls per photo; also covers abandoned upload objects.
                var roots = List.of("originals/", "derived/", "recipes/", "replacement-uploads/").stream()
                        .map(prefix -> storage.objectKey(prefix + entry.albumId() + "/")).toList();
                for (String root : roots) storage.deletePrefix(root);
                for (Photo photo : removed.get().photos()) {
                    for (String key : new String[]{photo.objectKey(), photo.thumbnailKey(), photo.displayKey()})
                        if (key != null && roots.stream().noneMatch(key::startsWith)) storage.delete(key);
                }
                repository.delete(entry.albumId());
                for (var child : entries(deleted.owner(), "")) if (child.entry().albumId().equals(entry.albumId())) repository.deleteTrash(deleted.owner(), child.entry().id().toString());
            }
        } else {
            var removed = repository.findPhotoIncludingDeleted(entry.albumId(), entry.photoId()).filter(p -> p.status() == PhotoStatus.TRASHED || p.status() == PhotoStatus.PURGING);
            if (removed.isPresent()) {
                if (removed.get().status() == PhotoStatus.TRASHED && repository.updatePhotoStatus(entry.albumId(), entry.photoId(), PhotoStatus.TRASHED, PhotoStatus.PURGING).isEmpty())
                    throw error(HttpStatus.CONFLICT, "The photo is no longer deleted");
                purgePhotoMedia(entry.albumId(), removed.get());
                repository.deletePhoto(entry.albumId(), entry.photoId());
                history.delete(entry.albumId(), entry.photoId());
                repository.deleteMetadata(entry.albumId(), "FAVORITE#" + entry.photoId());
            }
        }
        repository.deleteTrash(deleted.owner(), entry.id().toString());
    }
    private void purgePhotoMedia(UUID albumId, Photo photo) {
        for (String key : new String[]{photo.objectKey(), photo.thumbnailKey(), photo.displayKey()}) if (key != null && !key.isBlank()) storage.delete(key);
        for (String prefix : List.of("originals/", "derived/", "recipes/", "replacement-uploads/"))
            storage.deletePrefix(storage.objectKey(prefix + albumId + "/" + photo.id() + "/"));
    }

    @PostMapping("/albums/{albumId}/photos/{photoId}/transfer")
    public PhotoResponse transfer(@PathVariable UUID albumId, @PathVariable UUID photoId, @RequestBody TransferRequest request) throws IOException {
        Photo source = photo(albumId, photoId);
        if (request.destinationAlbumId() == null) throw error(HttpStatus.BAD_REQUEST, "Choose a destination album");
        AccessInterceptor.requireAccess(repository, currentUser.get(), request.destinationAlbumId());
        album(request.destinationAlbumId());
        if (!Set.of("copy", "move").contains(Objects.requireNonNullElse(request.mode(), "")) || albumId.equals(request.destinationAlbumId()))
            throw error(HttpStatus.BAD_REQUEST, "Choose another album and a copy or move action");
        if (source.status() != PhotoStatus.READY || request.version() == null || request.version() != PhotoHistory.version(source))
            throw error(HttpStatus.CONFLICT, "The photo changed or is not ready. Reload before transferring it.");
        UUID destination = request.destinationAlbumId(), id = UUID.randomUUID();
        boolean committed = false;
        try {
            var versions = history.versions(albumId, source);
            String currentKey = AlbumController.originalKey(destination, id, PhotoHistory.version(source), AlbumController.extension(source.filename(), source.contentType()));
            Photo current = new Photo(id, source.filename(), source.contentType(), source.size(), storage.objectKey(currentKey), Instant.now(), source.editedAt(),
                    PhotoStatus.PROCESSING, source.width(), source.height(), source.takenAt(), null, null);
            // S3 events can run as soon as a copy finishes. The row must exist before
            // writing the current original, and its recipe must exist before that event.
            if (!repository.addPhoto(destination, current)) throw error(HttpStatus.CONFLICT, "Destination album is unavailable");
            if (repository.getMetadata(albumId, "FAVORITE#" + photoId).isPresent()) repository.putMetadata(destination, "FAVORITE#" + id, "true");
            for (var version : versions.entrySet()) {
                Photo original = version.getValue();
                String relative = AlbumController.originalKey(destination, id, version.getKey(), AlbumController.extension(original.filename(), original.contentType()));
                String recipe = storage.objectKey(PhotoHistory.recipeKey(albumId, photoId, version.getKey()));
                if (storage.size(recipe).isPresent()) storage.copyObject(recipe, PhotoHistory.recipeKey(destination, id, version.getKey()), "application/json");
                String key = storage.copyObject(original.objectKey(), relative, original.contentType());
                Photo copy = new Photo(id, original.filename(), original.contentType(), original.size(), key, Instant.now(), original.editedAt(),
                        PhotoStatus.PROCESSING, original.width(), original.height(), original.takenAt(), null, null);
                if (version.getKey() != PhotoHistory.version(source)) history.archive(destination, copy);
            }
            processing.uploaded(destination, id);
            if (request.mode().equals("move")) {
                album(albumId);
                if (!repository.commitPhotoMove(albumId, photoId, source.objectKey(), destination, id))
                    throw error(HttpStatus.CONFLICT, "The photo or destination changed. The source has not been moved.");
                committed = true;
                albums.deletePhotoMedia(albumId, source); history.delete(albumId, photoId); repository.deleteMetadata(albumId, "FAVORITE#" + photoId);
            }
            committed = true;
            return albums.getAlbum(destination).photos().stream().filter(p -> p.id().equals(id)).findFirst().orElseThrow();
        } catch (RuntimeException e) {
            if (!committed) {
                repository.deletePhoto(destination, id);
                try { purgePhotoMedia(destination, new Photo(id, source.filename(), source.contentType(), source.size(), "", Instant.now(), null)); history.delete(destination, id); repository.deleteMetadata(destination, "FAVORITE#" + id); }
                catch (RuntimeException cleanup) { e.addSuppressed(cleanup); }
            }
            throw e;
        }
    }

    public record FavoriteRequest(Boolean favorite) {}
    public record OrderRequest(List<UUID> photoIds) {}
    public record TransferRequest(UUID destinationAlbumId, String mode, Integer version) {}
    public record TrashEntry(UUID id, UUID albumId, UUID photoId, String albumName, String name, String kind, int count,
                             PhotoStatus status, Instant deletedAt, Instant expiresAt) {}
    public record TrashView(UUID id, UUID albumId, UUID photoId, String albumName, String name, String kind, int count, Instant deletedAt, Instant expiresAt, String previewUrl, String owner) {}
}
