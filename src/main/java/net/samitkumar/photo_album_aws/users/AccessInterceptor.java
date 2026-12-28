package net.samitkumar.photo_album_aws.users;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;

import java.util.Map;
import java.util.UUID;

/**
 * Runs before every signed-in API route: requires a user, requires an admin under {@code /api/admin}, and lets a route
 * with an {@code {albumId}} through only for that album's owner. Album ids in a request body are checked by the
 * controller that reads them, with {@link #requireOwner}.
 */
public final class AccessInterceptor implements HandlerInterceptor {
    private final CurrentUser currentUser;
    private final AlbumRepository repository;

    public AccessInterceptor(CurrentUser currentUser, AlbumRepository repository) {
        this.currentUser = currentUser;
        this.repository = repository;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        var user = currentUser.get();
        String route = String.valueOf(request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE));
        if (route.startsWith("/api/admin") && !user.admin()) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Only an admin can do this");
        if (request.getAttribute(HandlerMapping.URI_TEMPLATE_VARIABLES_ATTRIBUTE) instanceof Map<?, ?> variables
                && variables.get("albumId") instanceof String albumId) {
            UUID id;
            try { id = UUID.fromString(albumId); }
            catch (IllegalArgumentException e) { throw albumNotFound(); }
            requireOwner(repository, user.library(), id);
        }
        return true;
    }

    /** Someone else's album looks exactly like one that does not exist. */
    public static void requireOwner(AlbumRepository repository, String library, UUID albumId) {
        if (!repository.ownerOf(albumId).filter(library::equals).isPresent()) throw albumNotFound();
    }

    private static ResponseStatusException albumNotFound() { return new ResponseStatusException(HttpStatus.NOT_FOUND, "Album not found"); }
}
