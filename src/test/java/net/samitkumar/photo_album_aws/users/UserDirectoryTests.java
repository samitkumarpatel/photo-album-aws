package net.samitkumar.photo_album_aws.users;

import net.samitkumar.photo_album_aws.users.UserDirectory.EmailStatus;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.cognitoidentityprovider.model.*;
import software.amazon.awssdk.services.sesv2.SesV2Client;
import software.amazon.awssdk.services.sesv2.model.*;
import software.amazon.awssdk.services.sesv2.model.NotFoundException;

import java.time.Instant;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

/** Drives the directory against small stand-ins that keep state like Cognito and SES do. */
class UserDirectoryTests {
    private final Map<String, UserType> pool = new LinkedHashMap<>();
    private final Map<String, GetEmailIdentityResponse> identities = new LinkedHashMap<>();
    private final List<String> calls = new ArrayList<>();
    private RuntimeException sesFailure;

    private final CognitoIdentityProviderClient cognito = new CognitoIdentityProviderClient() {
        @Override public String serviceName() { return "cognito-idp"; }
        @Override public void close() {}
        @Override public AdminCreateUserResponse adminCreateUser(AdminCreateUserRequest r) {
            if (pool.values().stream().anyMatch(u -> u.attributes().stream().anyMatch(a -> a.value().equals(r.username())))) throw UsernameExistsException.builder().build();
            assertEquals(MessageActionType.SUPPRESS, r.messageAction()); assertNull(r.temporaryPassword());
            assertTrue(r.userAttributes().contains(AttributeType.builder().name("email_verified").value("true").build()));
            var user = UserType.builder().username("sub-" + r.username()).attributes(r.userAttributes()).enabled(true).userCreateDate(Instant.now()).build();
            pool.put(user.username(), user);
            return AdminCreateUserResponse.builder().user(user).build();
        }
        @Override public AdminGetUserResponse adminGetUser(AdminGetUserRequest r) {
            if (!pool.containsKey(r.username())) throw UserNotFoundException.builder().build();
            return AdminGetUserResponse.builder().username(r.username()).userAttributes(pool.get(r.username()).attributes()).build();
        }
        @Override public AdminDeleteUserResponse adminDeleteUser(AdminDeleteUserRequest r) { pool.remove(r.username()); calls.add("delete"); return AdminDeleteUserResponse.builder().build(); }
        @Override public AdminDisableUserResponse adminDisableUser(AdminDisableUserRequest r) { calls.add("disable"); return AdminDisableUserResponse.builder().build(); }
        @Override public AdminEnableUserResponse adminEnableUser(AdminEnableUserRequest r) { calls.add("enable"); return AdminEnableUserResponse.builder().build(); }
        @Override public AdminUserGlobalSignOutResponse adminUserGlobalSignOut(AdminUserGlobalSignOutRequest r) { calls.add("sign-out"); return AdminUserGlobalSignOutResponse.builder().build(); }
        // One user per page, so the paging is exercised.
        @Override public ListUsersResponse listUsers(ListUsersRequest r) {
            int index = r.paginationToken() == null ? 0 : Integer.parseInt(r.paginationToken());
            var all = List.copyOf(pool.values());
            return ListUsersResponse.builder().users(all.subList(index, Math.min(index + 1, all.size()))).paginationToken(index + 1 < all.size() ? "" + (index + 1) : null).build();
        }
        @Override public ListUsersInGroupResponse listUsersInGroup(ListUsersInGroupRequest r) {
            assertEquals("admin", r.groupName());
            return ListUsersInGroupResponse.builder().users(pool.values().stream().filter(u -> u.username().equals("sub-admin@example.com")).toList()).build();
        }
    };
    private final SesV2Client ses = new SesV2Client() {
        @Override public String serviceName() { return "ses"; }
        @Override public void close() {}
        @Override public CreateEmailIdentityResponse createEmailIdentity(CreateEmailIdentityRequest r) {
            if (sesFailure != null) throw sesFailure;
            if (identities.containsKey(r.emailIdentity())) throw AlreadyExistsException.builder().build();
            identity(r.emailIdentity(), VerificationStatus.PENDING, r.tags());
            return CreateEmailIdentityResponse.builder().build();
        }
        @Override public GetEmailIdentityResponse getEmailIdentity(GetEmailIdentityRequest r) {
            if (!identities.containsKey(r.emailIdentity())) throw NotFoundException.builder().build();
            return identities.get(r.emailIdentity());
        }
        @Override public DeleteEmailIdentityResponse deleteEmailIdentity(DeleteEmailIdentityRequest r) { identities.remove(r.emailIdentity()); calls.add("ses-delete"); return DeleteEmailIdentityResponse.builder().build(); }
        @Override public ListEmailIdentitiesResponse listEmailIdentities(ListEmailIdentitiesRequest r) {
            return ListEmailIdentitiesResponse.builder().emailIdentities(identities.entrySet().stream().map(e -> IdentityInfo.builder().identityName(e.getKey()).verificationStatus(e.getValue().verificationStatus()).build()).toList()).build();
        }
    };
    private final UserDirectory users = new UserDirectory(cognito, ses, "pool");

    private void identity(String email, VerificationStatus status, List<Tag> tags) {
        identities.put(email, GetEmailIdentityResponse.builder().verificationStatus(status).verifiedForSendingStatus(status == VerificationStatus.SUCCESS).tags(tags).build());
    }
    private void setStatus(String email, VerificationStatus status) { identity(email, status, identities.get(email).tags()); }
    private static int status(org.junit.jupiter.api.function.Executable action) { return assertThrows(ResponseStatusException.class, action).getStatusCode().value(); }

    @Test void addingRegistersTheAddressAndItsStatusFollowsTheConfirmation() {
        assertEquals(EmailStatus.WAITING, users.add("a@example.com").emailStatus());
        users.add("admin@example.com");
        setStatus("a@example.com", VerificationStatus.SUCCESS); setStatus("admin@example.com", VerificationStatus.FAILED);
        var people = users.list();
        assertEquals(List.of("a@example.com", "admin@example.com"), people.stream().map(UserDirectory.Person::email).toList());
        assertEquals(List.of(EmailStatus.READY, EmailStatus.EXPIRED), people.stream().map(UserDirectory.Person::emailStatus).toList());
        assertEquals(List.of(false, true), people.stream().map(UserDirectory.Person::admin).toList());
    }

    @Test void emailsAreReadOnceAMinute() {
        String id = users.add("a@example.com").id();
        assertEquals(Map.of(id, "a@example.com"), users.emails());
        pool.clear();
        assertEquals(Map.of(id, "a@example.com"), users.emails());
    }

    @Test void aDuplicateSendsNoEmailAndAnSesFailureLeavesNoAccount() {
        users.add("a@example.com"); identities.clear();
        assertEquals(409, status(() -> users.add("a@example.com")));
        assertTrue(identities.isEmpty());
        sesFailure = software.amazon.awssdk.services.sesv2.model.LimitExceededException.builder().build();
        assertThrows(RuntimeException.class, () -> users.add("b@example.com"));
        assertEquals(Set.of("sub-a@example.com"), pool.keySet());
    }

    @Test void aKnownConfirmedAddressIsReadyAtOnceAndSurvivesRemoval() {
        identity("old@example.com", VerificationStatus.SUCCESS, List.of());
        var person = users.add("old@example.com");
        assertEquals(EmailStatus.READY, person.emailStatus());
        users.remove(person.id());
        assertTrue(identities.containsKey("old@example.com")); assertTrue(pool.isEmpty());
        assertEquals(List.of("disable", "sign-out", "delete"), calls);
    }

    @Test void resendReplacesOnlyUnconfirmedIdentitiesTheAppCreated() {
        String id = users.add("a@example.com").id();
        setStatus("a@example.com", VerificationStatus.FAILED);
        users.resendConfirmation(id);
        assertEquals(VerificationStatus.PENDING, identities.get("a@example.com").verificationStatus());
        setStatus("a@example.com", VerificationStatus.SUCCESS);
        assertEquals(409, status(() -> users.resendConfirmation(id)));
        identity("a@example.com", VerificationStatus.PENDING, List.of());
        assertEquals(409, status(() -> users.resendConfirmation(id)));
        assertEquals(1, Collections.frequency(calls, "ses-delete"));
        assertEquals(404, status(() -> users.resendConfirmation("nobody")));
    }

    @Test void removalDeletesTheIdentityTheAppCreated() {
        users.remove(users.add("a@example.com").id());
        assertTrue(identities.isEmpty()); assertTrue(pool.isEmpty());
        assertEquals(404, status(() -> users.setEnabled("nobody", false)));
    }
}
