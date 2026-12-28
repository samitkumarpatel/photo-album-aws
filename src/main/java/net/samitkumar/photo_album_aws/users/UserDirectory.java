package net.samitkumar.photo_album_aws.users;

import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.cognitoidentityprovider.model.AttributeType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.MessageActionType;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UserNotFoundException;
import software.amazon.awssdk.services.cognitoidentityprovider.model.UsernameExistsException;
import software.amazon.awssdk.services.sesv2.SesV2Client;
import software.amazon.awssdk.services.sesv2.model.AlreadyExistsException;
import software.amazon.awssdk.services.sesv2.model.GetEmailIdentityResponse;
import software.amazon.awssdk.services.sesv2.model.NotFoundException;
import software.amazon.awssdk.services.sesv2.model.Tag;
import software.amazon.awssdk.services.sesv2.model.VerificationStatus;

import java.time.Instant;
import java.util.*;

/**
 * Accounts in the Cognito user pool, each paired with an SES email identity. SES is in its sandbox and only delivers
 * to confirmed addresses, so adding a user registers the address and AWS emails them a confirmation link. Until they
 * click it, they cannot receive sign-in codes.
 */
public class UserDirectory {
    /** Marks identities this app created. Others, such as the first admin's, belong to Terraform and are never deleted. */
    private static final Tag OWNED = Tag.builder().key("CreatedBy").value("photo-album-users").build();
    private final CognitoIdentityProviderClient cognito;
    private final SesV2Client ses;
    private final String poolId;
    private volatile Emails emails = new Emails(Map.of(), Instant.EPOCH);

    UserDirectory(CognitoIdentityProviderClient cognito, SesV2Client ses, String poolId) {
        this.cognito = cognito;
        this.ses = ses;
        this.poolId = poolId;
    }

    /** READY can receive codes, WAITING has not clicked the link yet, EXPIRED needs a new link. */
    public enum EmailStatus { READY, WAITING, EXPIRED }

    public record Person(String id, String email, boolean admin, boolean enabled, EmailStatus emailStatus, Instant createdAt) {}

    public List<Person> list() {
        var admins = new HashSet<String>();
        cognito.listUsersInGroupPaginator(r -> r.userPoolId(poolId).groupName(GatewayUser.ADMIN_GROUP)).users().forEach(u -> admins.add(u.username()));
        var statuses = emailStatuses();
        return cognito.listUsersPaginator(r -> r.userPoolId(poolId)).users().stream().map(u -> {
            String email = email(u.attributes());
            return new Person(u.username(), email, admins.contains(u.username()), Boolean.TRUE.equals(u.enabled()),
                    statuses.getOrDefault(email.toLowerCase(Locale.ROOT), EmailStatus.EXPIRED), u.userCreateDate());
        }).sorted(Comparator.comparing(Person::email)).toList();
    }

    /** Email address by user id, at most a minute old: the album list asks for every album. */
    Map<String, String> emails() {
        var current = emails;
        if (current.readAt().isAfter(Instant.now().minusSeconds(60))) return current.byId();
        var byId = new HashMap<String, String>();
        cognito.listUsersPaginator(r -> r.userPoolId(poolId)).users().forEach(u -> byId.put(u.username(), email(u.attributes())));
        emails = new Emails(byId, Instant.now());
        return byId;
    }
    private record Emails(Map<String, String> byId, Instant readAt) {}

    /** Creates the account first: a duplicate then fails before anything is emailed. */
    public Person add(String email) {
        String id;
        try {
            var user = cognito.adminCreateUser(r -> r.userPoolId(poolId).username(email).messageAction(MessageActionType.SUPPRESS)
                    .userAttributes(attribute("email", email), attribute("email_verified", "true"))).user();
            id = user.username();
        } catch (UsernameExistsException e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This person has already been added");
        }
        try { register(email); }
        catch (AlreadyExistsException e) { /* Known to SES already: its current status applies. */ }
        catch (RuntimeException e) {
            cognito.adminDeleteUser(r -> r.userPoolId(poolId).username(id));
            throw e;
        }
        return new Person(id, email, false, true, identity(email).map(UserDirectory::status).orElse(EmailStatus.EXPIRED), Instant.now());
    }

    /** SES has no resend: a new link needs a new identity. */
    public void resendConfirmation(String id) {
        String email = emailOf(id);
        var identity = identity(email);
        if (identity.isPresent()) {
            if (status(identity.get()) == EmailStatus.READY) throw new ResponseStatusException(HttpStatus.CONFLICT, "This address is already confirmed");
            if (!identity.get().tags().contains(OWNED))
                throw new ResponseStatusException(HttpStatus.CONFLICT, "This address was registered outside the app. Resend its confirmation from the AWS console.");
            ses.deleteEmailIdentity(r -> r.emailIdentity(email));
        }
        register(email);
    }

    /** Disabling also ends refresh tokens. An access token already issued works until it expires, at most an hour. */
    public void setEnabled(String id, boolean enabled) {
        emailOf(id);
        if (enabled) { cognito.adminEnableUser(r -> r.userPoolId(poolId).username(id)); return; }
        cognito.adminDisableUser(r -> r.userPoolId(poolId).username(id));
        cognito.adminUserGlobalSignOut(r -> r.userPoolId(poolId).username(id));
    }

    public void remove(String id) {
        String email = emailOf(id);
        setEnabled(id, false);
        if (identity(email).filter(i -> i.tags().contains(OWNED)).isPresent()) ses.deleteEmailIdentity(r -> r.emailIdentity(email));
        cognito.adminDeleteUser(r -> r.userPoolId(poolId).username(id));
    }

    private void register(String email) { ses.createEmailIdentity(r -> r.emailIdentity(email).tags(OWNED)); }

    private String emailOf(String id) {
        try { return email(cognito.adminGetUser(r -> r.userPoolId(poolId).username(id)).userAttributes()); }
        catch (UserNotFoundException e) { throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Person not found"); }
    }

    private Optional<GetEmailIdentityResponse> identity(String email) {
        try { return Optional.of(ses.getEmailIdentity(r -> r.emailIdentity(email))); }
        catch (NotFoundException e) { return Optional.empty(); }
    }

    /** One listing instead of a lookup per person: SES allows about one management call a second. */
    private Map<String, EmailStatus> emailStatuses() {
        var result = new HashMap<String, EmailStatus>();
        String next = null;
        do {
            String token = next;
            var page = ses.listEmailIdentities(r -> r.pageSize(1000).nextToken(token));
            page.emailIdentities().forEach(i -> result.put(i.identityName().toLowerCase(Locale.ROOT), status(i.verificationStatus())));
            next = page.nextToken();
        } while (next != null);
        return result;
    }

    private static EmailStatus status(GetEmailIdentityResponse identity) {
        return Boolean.TRUE.equals(identity.verifiedForSendingStatus()) ? EmailStatus.READY : status(identity.verificationStatus());
    }
    private static EmailStatus status(VerificationStatus status) {
        return status == VerificationStatus.SUCCESS ? EmailStatus.READY : status == VerificationStatus.PENDING ? EmailStatus.WAITING : EmailStatus.EXPIRED;
    }
    private static AttributeType attribute(String name, String value) { return AttributeType.builder().name(name).value(value).build(); }
    private static String email(List<AttributeType> attributes) {
        return attributes.stream().filter(a -> "email".equals(a.name())).map(AttributeType::value).findFirst().orElse("");
    }
}
