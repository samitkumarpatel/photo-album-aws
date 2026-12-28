package net.samitkumar.photo_album_aws.users;

import com.amazonaws.serverless.proxy.RequestReader;
import com.amazonaws.serverless.proxy.model.HttpApiV2ProxyRequestContext;
import org.springframework.http.HttpStatus;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.server.ResponseStatusException;

import java.util.Arrays;
import java.util.Map;

/**
 * Reads the user from the claims API Gateway's JWT authorizer validated. They arrive in the Lambda event, not in a
 * header, so a caller cannot supply them. This holds only while the function is reachable solely through that gateway.
 */
final class GatewayUser implements CurrentUser {
    static final String ADMIN_GROUP = "admin";
    private final String defaultLibraryUserId;

    GatewayUser(String defaultLibraryUserId) { this.defaultLibraryUserId = defaultLibraryUserId; }

    @Override
    public User get() {
        var claims = claims();
        String id = claims.get("sub");
        if (id == null || id.isBlank()) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Please sign in");
        return new User(id, libraryOf(id), inGroup(claims.get("cognito:groups"), ADMIN_GROUP));
    }

    @Override
    public String libraryOf(String userId) { return userId.equals(defaultLibraryUserId) ? DEFAULT_LIBRARY : userId; }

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
