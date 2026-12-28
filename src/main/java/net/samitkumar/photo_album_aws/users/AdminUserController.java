package net.samitkumar.photo_album_aws.users;

import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/** Who may sign in. {@link AccessInterceptor} admits only admins to {@code /api/admin}. */
@RestController
@RequestMapping("/api/admin/users")
@ConditionalOnExpression("!'${spring.application.auth.user-pool-id:}'.isBlank()")
class AdminUserController {
    private static final Pattern EMAIL = Pattern.compile("[^@\\s,;<>\"]{1,64}@[a-z0-9.-]+\\.[a-z]{2,}");
    private final UserDirectory users;
    private final CurrentUser currentUser;
    private final AlbumRepository repository;

    AdminUserController(UserDirectory users, CurrentUser currentUser, AlbumRepository repository) {
        this.users = users;
        this.currentUser = currentUser;
        this.repository = repository;
    }

    @GetMapping
    List<UserDirectory.Person> list() { return users.list(); }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    UserDirectory.Person add(@RequestBody AddPerson request) {
        String email = request.email() == null ? "" : request.email().strip().toLowerCase(Locale.ROOT);
        if (email.length() > 254 || !EMAIL.matcher(email).matches()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Enter a valid email address");
        return users.add(email);
    }

    @PostMapping("/{userId}/confirmation")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void resend(@PathVariable String userId) { users.resendConfirmation(userId); }

    @PutMapping("/{userId}/enabled")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void enable(@PathVariable String userId, @RequestBody Enabled request) {
        if (request.enabled() == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose whether this person can sign in");
        if (!request.enabled()) notSelf(userId);
        users.setEnabled(userId, request.enabled());
    }

    /** Refused while the person has albums, deleted ones included: they would be left without an owner. */
    @DeleteMapping("/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void remove(@PathVariable String userId) {
        notSelf(userId);
        String library = currentUser.libraryOf(userId);
        if (repository.hasAlbums(library))
            throw new ResponseStatusException(HttpStatus.CONFLICT, "This person still has albums. Turn off their access instead, or delete the albums first, also from Recently Deleted.");
        users.remove(userId);
        repository.listPreferences(library, "").keySet().forEach(key -> repository.deletePreference(library, key));
    }

    /** Also guarantees that one working admin always remains. */
    private void notSelf(String userId) {
        if (currentUser.get().id().equals(userId)) throw new ResponseStatusException(HttpStatus.CONFLICT, "You cannot remove your own access");
    }

    record AddPerson(String email) {}
    record Enabled(Boolean enabled) {}
}
