package net.samitkumar.photo_album_aws.users;

/** Who is making the current request. */
@FunctionalInterface
public interface CurrentUser {
    /** Owner of everything created without sign-in: local development, and the library from before accounts existed. */
    String DEFAULT_LIBRARY = "default";

    /** The signed-in user. Throws 401 when the request carries no validated identity. */
    User get();

    /** The library that holds this user's albums, trash and presets. */
    default String library() { return get().library(); }

    /** The library of any user, signed in or not. */
    default String libraryOf(String userId) { return DEFAULT_LIBRARY; }

    /** For an admin looking at another person's library: that person's email. Null for one's own library and for everyone else. */
    default String ownerLabel(String library) { return null; }

    /** Everyone is the same user: local development and tests. */
    static CurrentUser local() {
        var user = new User("local", DEFAULT_LIBRARY, false);
        return () -> user;
    }

    /**
     * @param id      Cognito {@code sub}
     * @param library owner key of the user's albums; the id, except for the admin who inherited the original library
     */
    record User(String id, String library, boolean admin) {
        /** Admins manage every library, everyone else only their own. */
        public boolean mayAccess(String owner) { return admin || library.equals(owner); }
    }
}
