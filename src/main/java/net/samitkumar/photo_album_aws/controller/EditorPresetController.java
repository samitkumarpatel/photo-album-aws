package net.samitkumar.photo_album_aws.controller;

import net.samitkumar.photo_album_aws.PhotoHistory;
import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import net.samitkumar.photo_album_aws.users.CurrentUser;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.*;

/** Color-only looks in the signed-in user's library. Never exposed by shared-gallery routes. */
@RestController
@RequestMapping("/api/editor-presets")
public class EditorPresetController {
    private static final String PREFIX = "PRESET#";
    private static final Set<String> COLORS = Set.of("red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta");
    private static final Set<String> FILTERS = Set.of("none", "vivid", "warm", "cool", "film", "drama", "fade", "mono", "noir", "sepia", "portrait", "landscape", "golden");
    private static final Set<String> SIGNED = Set.of("exposure", "brightness", "contrast", "highlights", "shadows", "saturation", "vibrance", "warmth", "tint", "clarity");
    private static final Set<String> UNSIGNED = Set.of("fade", "sharpen", "denoise", "grain", "blur", "vignette");
    private final AlbumRepository repository;

    private final CurrentUser currentUser;

    public EditorPresetController(AlbumRepository repository, CurrentUser currentUser) {
        this.repository = repository;
        this.currentUser = currentUser;
    }

    @GetMapping
    public List<Preset> list() {
        return repository.listPreferences(currentUser.library(), PREFIX).values().stream().map(json -> PhotoHistory.JSON.readValue(json, Preset.class))
                .sorted(Comparator.comparing(Preset::createdAt).reversed().thenComparing(Preset::id)).toList();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Preset create(@RequestBody CreatePreset request) {
        if (request == null || request.name() == null || request.name().isBlank() || request.name().strip().length() > 60)
            throw bad("Give the preset a name of 1–60 characters");
        validate(request.look());
        var result = new Preset(UUID.randomUUID(), request.name().strip(), request.look(), Instant.now());
        repository.putPreference(currentUser.library(), PREFIX + result.id(), PhotoHistory.JSON.writeValueAsString(result));
        return result;
    }

    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID id) { repository.deletePreference(currentUser.library(), PREFIX + id); }

    private static void validate(Look look) {
        if (look == null || look.schemaVersion() != 2 || look.adjust() == null || look.filter() == null || look.auto() == null
                || look.levels() == null || look.curve() == null || look.hsl() == null) throw bad("Invalid color preset");
        var keys = new HashSet<>(SIGNED); keys.addAll(UNSIGNED);
        if (!look.adjust().keySet().equals(keys)) throw bad("Invalid preset adjustments");
        look.adjust().forEach((key, value) -> bounded(value, SIGNED.contains(key) ? -100 : 0, 100));
        if (!FILTERS.contains(look.filter().id() == null ? "" : look.filter().id())) throw bad("Invalid preset filter");
        bounded(look.filter().strength(), 0, 100); bounded(look.auto().strength(), 0, 100);
        bounded(look.levels().black(), 0, 254); bounded(look.levels().white(), 1, 255); bounded(look.levels().gamma(), .1, 3);
        if (look.levels().black() >= look.levels().white()) throw bad("White point must exceed black point");
        if (look.curve().size() != 5) throw bad("A curve needs five output points");
        look.curve().forEach(value -> bounded(value, 0, 255));
        if (!look.hsl().keySet().equals(COLORS)) throw bad("Invalid preset color ranges");
        look.hsl().values().forEach(range -> {
            if (range == null) throw bad("Invalid preset color range");
            bounded(range.hue(), -180, 180); bounded(range.saturation(), -100, 100); bounded(range.lightness(), -100, 100);
        });
    }

    private static void bounded(Number value, double min, double max) {
        if (value == null || !Double.isFinite(value.doubleValue()) || value.doubleValue() < min || value.doubleValue() > max)
            throw bad("Preset settings are outside their allowed range");
    }
    private static ResponseStatusException bad(String message) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, message); }
    public record CreatePreset(String name, Look look) {}
    public record Preset(UUID id, String name, Look look, Instant createdAt) {}
    public record Look(int schemaVersion, Map<String, Double> adjust, Filter filter, Auto auto, Levels levels, List<Double> curve, Map<String, Mixer> hsl) {}
    public record Filter(String id, Double strength) {}
    public record Auto(boolean on, Double strength) {}
    public record Levels(Double black, Double white, Double gamma) {}
    public record Mixer(Double hue, Double saturation, Double lightness) {}
}
