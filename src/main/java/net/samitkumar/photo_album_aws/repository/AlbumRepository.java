package net.samitkumar.photo_album_aws.repository;

import net.samitkumar.photo_album_aws.controller.AlbumController.Album;
import net.samitkumar.photo_album_aws.controller.AlbumController.Photo;
import net.samitkumar.photo_album_aws.controller.AlbumController.PhotoStatus;
import net.samitkumar.photo_album_aws.controller.AlbumController.Share;
import net.samitkumar.photo_album_aws.controller.AlbumController.ShareSummary;

import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Persistence for albums, their photos, and share links.
 *
 * <p>Every operation that depends on another record existing is atomic in the implementation: adding a photo to an
 * album deleted a moment earlier fails instead of leaving an orphan. Albums are returned with their photos sorted by
 * upload time.
 */
public interface AlbumRepository {

    /** All albums of one owner with their photos, newest album first. */
    List<Album> findAll(String owner);

    /** Everyone who has an album, counting deleted but recoverable ones. */
    Set<String> owners();

    /** The album's owner, also while the album is deleted but recoverable. Empty if it does not exist. */
    Optional<String> ownerOf(UUID albumId);

    /** Whether the owner has any album, counting deleted but recoverable ones. */
    boolean hasAlbums(String owner);

    Optional<Album> findById(UUID albumId);

    /** Hidden albums retain their rows/media until restored or permanently removed. */
    Optional<Album> findDeletedById(UUID albumId);
    boolean setAlbumDeleted(UUID albumId, boolean expected, boolean deleted);
    Optional<Photo> findPhotoIncludingDeleted(UUID albumId, UUID photoId);

    /** Stores a new album. Its photo list is ignored. */
    void create(String owner, Album album);

    /** Changes name and/or description; a null argument keeps the current value. Empty if the album does not exist. */
    Optional<Album> update(UUID albumId, String name, String description);

    /** Removes the album and its photo records, returning what was removed so media can be cleaned up. */
    Optional<Album> delete(UUID albumId);

    /** Adds a photo record. False if the album no longer exists. */
    boolean addPhoto(UUID albumId, Photo photo);

    /** Overwrites an existing photo record. False if the photo no longer exists. */
    boolean replacePhoto(UUID albumId, Photo photo);

    /**
     * Overwrites a photo record only if it still points at {@code expectedObjectKey}, so work done for one original
     * cannot land on top of a newer version written meanwhile. False if the photo is gone or has another original.
     */
    boolean replacePhotoIfCurrent(UUID albumId, Photo photo, String expectedObjectKey);

    /**
     * Moves a photo from {@code expected} to {@code next} status, only if it is still in {@code expected}; a photo
     * without a stored status counts as {@code READY}. Returns the updated photo, or empty if the photo does not exist
     * or is in another status (someone else moved it first).
     */
    Optional<Photo> updatePhotoStatus(UUID albumId, UUID photoId, PhotoStatus expected, PhotoStatus next);

    /** Removes a photo record and returns it. Empty if it did not exist. */
    Optional<Photo> deletePhoto(UUID albumId, UUID photoId);

    /** Removes only the original the caller inspected; protects concurrent edits during transfers/deletion. */
    Optional<Photo> deletePhotoIfCurrent(UUID albumId, UUID photoId, String expectedObjectKey);

    /** Commit a move only while both albums and the complete destination record still exist and are live. */
    boolean commitPhotoMove(UUID sourceAlbumId, UUID photoId, String expectedObjectKey, UUID destinationAlbumId, UUID destinationPhotoId);

    void saveShare(String token, Share share);

    Optional<Share> findShare(String token);

    void deleteShare(String token);

    /** Every share link created for this album, expired or not; the caller filters by {@code expiresAt}. */
    List<ShareSummary> listShares(UUID albumId);

    /** Album-scoped creative metadata, stored separately from photo rows. */
    void putMetadata(UUID albumId, String key, String json);
    Optional<String> getMetadata(UUID albumId, String key);
    java.util.Map<String, String> listMetadata(UUID albumId, String prefix);
    void deleteMetadata(UUID albumId, String prefix);

    /** One owner's preferences, independent of album deletion. Keys are exact on deletion. */
    void putPreference(String owner, String key, String json);
    java.util.Map<String, String> listPreferences(String owner, String prefix);
    void deletePreference(String owner, String key);

    /** One owner's recovery records, independent of album partitions and not listed as albums. */
    void putTrash(String owner, String key, String json);
    java.util.Map<String, String> listTrash(String owner, String prefix);
    void deleteTrash(String owner, String prefix);
}
