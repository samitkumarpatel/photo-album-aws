package net.samitkumar.photo_album_aws.users;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import static org.junit.jupiter.api.Assertions.*;

class AuthModeTests {
    private final org.springframework.beans.factory.ObjectProvider<UserDirectory> none = new org.springframework.beans.factory.support.StaticListableBeanFactory().getBeanProvider(UserDirectory.class);
    private final UsersConfiguration configuration = new UsersConfiguration();

    @Test void lambdaIsClosedUnlessToldOtherwise() {
        assertThrows(ResponseStatusException.class, () -> configuration.currentUser("", "", "photo-album-dev-api", none).get());
        assertEquals("default", configuration.currentUser("", "", "", none).library());
        assertEquals("default", configuration.currentUser("local", "", "photo-album-dev-api", none).library());
        assertThrows(IllegalStateException.class, () -> configuration.currentUser("none", "", "", none));
    }

    @Test void localUsersAreNeverAdmins() { assertFalse(CurrentUser.local().get().admin()); }
}
