package net.samitkumar.photo_album_aws;

import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import net.samitkumar.photo_album_aws.users.CurrentUser;

import java.time.Instant;
import java.util.*;

/**
 * Append-only record of what happened to every share link. It is stored apart from albums and accounts, so it outlives
 * a revoked or expired link, a permanently deleted album and a removed person. It never grants access: links are checked
 * against their own rows.
 */
public final class ShareAudit {
    /** One partition for everyone, so an admin can still read the entries of a library that no longer has albums. */
    private static final String STORE = "share-audit";
    private final AlbumRepository repository;
    private final CurrentUser currentUser;

    public ShareAudit(AlbumRepository repository, CurrentUser currentUser) {
        this.repository = repository;
        this.currentUser = currentUser;
    }

    /** In the order they can happen to a link. IMPORTED describes a link from before this log existed. */
    public enum Action { CREATED, IMPORTED, UPDATED, REVOKED, ALBUM_DELETED }

    /**
     * @param owner   library of the album
     * @param by      user id of whoever did it; null for IMPORTED
     * @param endedAt when the link stopped working before its expiry, else null
     */
    public record Event(Instant at, Action action, String owner, String by, String token, UUID albumId, String albumName,
                        Instant expiresAt, String label, String recipient, Instant endedAt) {}

    public void record(Action action, UUID albumId, String albumName, String token, Instant expiresAt, String label, String recipient, Instant endedAt) {
        String owner = repository.ownerOf(albumId).orElseThrow();
        Instant now = Instant.now();
        var event = new Event(now, action, owner, action == Action.IMPORTED ? null : currentUser.get().id(), token, albumId, albumName, expiresAt, label, recipient, endedAt);
        repository.putPreference(STORE, owner + "#" + now + "#" + UUID.randomUUID(), PhotoHistory.JSON.writeValueAsString(event));
    }

    public boolean knows(UUID albumId, String token) {
        return repository.ownerOf(albumId).stream().flatMap(owner -> events(owner).stream()).anyMatch(event -> event.token().equals(token));
    }

    /** Oldest first. A null owner means every library. */
    public List<Event> events(String owner) {
        return repository.listPreferences(STORE, owner == null ? "" : owner + "#").values().stream()
                .map(json -> PhotoHistory.JSON.readValue(json, Event.class))
                .sorted(Comparator.comparing(Event::at).thenComparing(Event::action)).toList();
    }
}
