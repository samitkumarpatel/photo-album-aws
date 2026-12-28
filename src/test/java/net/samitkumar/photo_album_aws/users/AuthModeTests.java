package net.samitkumar.photo_album_aws.users;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import static org.junit.jupiter.api.Assertions.*;

class AuthModeTests {
    private final UsersConfiguration configuration = new UsersConfiguration();

    @Test void lambdaIsClosedUnlessToldOtherwise() {
        assertThrows(ResponseStatusException.class, () -> configuration.currentUser("", "", "photo-album-dev-api").get());
        assertEquals("default", configuration.currentUser("", "", "").library());
        assertEquals("default", configuration.currentUser("local", "", "photo-album-dev-api").library());
        assertThrows(IllegalStateException.class, () -> configuration.currentUser("none", "", ""));
    }

    @Test void localUsersAreNeverAdmins() { assertFalse(CurrentUser.local().get().admin()); }
}
