package net.samitkumar.photo_album_aws.controller;

import net.samitkumar.photo_album_aws.ShareAudit;
import net.samitkumar.photo_album_aws.ShareAudit.Action;
import net.samitkumar.photo_album_aws.ShareAudit.Event;
import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import net.samitkumar.photo_album_aws.users.CurrentUser;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.*;

/** Every share link ever made in the caller's library, also those of deleted albums. Admins see all libraries. */
@RestController
public class ShareAuditController {
    private final AlbumRepository repository;
    private final AlbumController albums;
    private final CurrentUser currentUser;
    private final ShareAudit audit;

    public ShareAuditController(AlbumRepository repository, AlbumController albums, CurrentUser currentUser) {
        this.repository = repository;
        this.albums = albums;
        this.currentUser = currentUser;
        this.audit = new ShareAudit(repository, currentUser);
    }

    /**
     * @param createdAt null for links from before the log existed
     * @param owner     for admins, whose library it is, when not their own
     * @param endedAt   when the link was closed ahead of its expiry, else null; {@code endReason} says how
     */
    public record AuditedLink(String token, UUID albumId, String albumName, String owner, String label, String recipient,
                              Instant createdAt, Instant expiresAt, Instant endedAt, Action endReason, List<Change> changes) {}
    public record Change(Instant at, Action action, String by, Instant expiresAt, String label) {}

    @GetMapping("/api/shares/history")
    public List<AuditedLink> history() {
        var user = currentUser.get();
        var names = new HashMap<String, String>();
        var byToken = new LinkedHashMap<String, List<Event>>();
        for (var event : audit.events(user.admin() ? null : user.library())) byToken.computeIfAbsent(event.token(), t -> new ArrayList<>()).add(event);
        var result = new ArrayList<AuditedLink>();
        byToken.values().forEach(events -> result.add(link(events, user, names)));
        // Links from before the log existed are written to it when they change or their album is deleted; until then read them here.
        for (String owner : user.admin() ? repository.owners() : Set.of(user.library()))
            for (var album : repository.findAll(owner))
                for (var old : albums.storedShares(album.id()))
                    if (!byToken.containsKey(old.token()))
                        result.add(new AuditedLink(old.token(), album.id(), album.name(), ownerLabel(owner, names), old.label(), old.recipient(),
                                null, old.expiresAt(), old.revokedAt(), old.revokedAt() == null ? null : Action.REVOKED, List.of()));
        result.sort(Comparator.comparing((AuditedLink link) -> link.createdAt() == null ? Instant.EPOCH : link.createdAt())
                .thenComparing(AuditedLink::expiresAt).reversed());
        return result;
    }

    private AuditedLink link(List<Event> events, CurrentUser.User user, Map<String, String> names) {
        var first = events.getFirst();
        var last = events.getLast();
        var end = events.stream().filter(event -> event.endedAt() != null).findFirst();
        var changes = events.stream().filter(event -> event.action() != Action.IMPORTED)
                .map(event -> new Change(event.at(), event.action(), actor(event.by(), user, names), event.expiresAt(), event.label())).toList();
        return new AuditedLink(last.token(), last.albumId(), last.albumName(), ownerLabel(last.owner(), names), last.label(), last.recipient(),
                first.action() == Action.CREATED ? first.at() : null, last.expiresAt(), end.map(Event::endedAt).orElse(null),
                end.map(event -> event.action() == Action.IMPORTED ? Action.REVOKED : event.action()).orElse(null), changes);
    }

    private String actor(String id, CurrentUser.User user, Map<String, String> names) {
        if (user.id().equals(id)) return "You";
        // Only admins can touch someone else's album, and only they may see other people's addresses.
        return user.admin() ? ownerLabel(currentUser.libraryOf(id), names) : "An admin";
    }
    private String ownerLabel(String library, Map<String, String> names) {
        if (!names.containsKey(library)) names.put(library, currentUser.ownerLabel(library));
        return names.get(library);
    }
}
