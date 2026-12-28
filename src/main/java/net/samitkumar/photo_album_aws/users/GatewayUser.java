package net.samitkumar.photo_album_aws.users;

import com.amazonaws.serverless.proxy.RequestReader;
import com.amazonaws.serverless.proxy.model.HttpApiV2ProxyRequestContext;
import org.springframework.http.HttpStatus;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.server.ResponseStatusException;

import java.util.Arrays;
import java.util.Map;
import java.util.function.Supplier;

/**
 * Reads the user from the claims API Gateway's JWT authorizer validated. They arrive in the Lambda event, not in a
 * header, so a caller cannot supply them. This holds only while the function is reachable solely through that gateway.
 */
final class GatewayUser implements CurrentUser {
    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(GatewayUser.class);
    static final String ADMIN_GROUP = "admin";
    private static final String UNKNOWN = "Unknown person";
    private final String defaultLibraryUserId;
    private final Supplier<Map<String, String>> emails;

    /** @param emails user ids and their email addresses, read only for admins */
    GatewayUser(String defaultLibraryUserId, Supplier<Map<String, String>> emails) {
        this.defaultLibraryUserId = defaultLibraryUserId;
        this.emails = emails;
    }

    @Override
    public User get() {
        var claims = claims();
        String id = claims.get("sub");
        if (id == null || id.isBlank()) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Please sign in");
        return new User(id, libraryOf(id), inGroup(claims.get("cognito:groups"), ADMIN_GROUP));
    }

    @Override
    public String libraryOf(String userId) { return userId.equals(defaultLibraryUserId) ? DEFAULT_LIBRARY : userId; }

    @Override
    public String ownerLabel(String library) {
        var user = get();
        if (!user.admin() || user.library().equals(library)) return null;
        try { return emails.get().getOrDefault(library.equals(DEFAULT_LIBRARY) ? defaultLibraryUserId : library, UNKNOWN); }
        catch (RuntimeException e) {
            // A name is not worth failing the album list for.
            log.warn("Could not read account emails", e);
            return UNKNOWN;
        }
    }

    private static Map<String, String> claims() {
        var request = RequestContextHolder.getRequestAttributes();
        if (request != null
                && request.getAttribute(RequestReader.HTTP_API_CONTEXT_PROPERTY, RequestAttributes.SCOPE_REQUEST) instanceof HttpApiV2ProxyRequestContext context
                && context.getAuthorizer() != null && context.getAuthorizer().getJwtAuthorizer() != null
                && context.getAuthorizer().getJwtAuthorizer().getClaims() != null)
            return context.getAuthorizer().getJwtAuthorizer().getClaims();
        return Map.of();
    }

    /** The gateway turns the token's list into text such as {@code [admin editors]}. */
    static boolean inGroup(String groups, String group) {
        return groups != null && Arrays.asList(groups.replaceAll("^\\[|]$", "").split("[\\s,]+")).contains(group);
    }
}
