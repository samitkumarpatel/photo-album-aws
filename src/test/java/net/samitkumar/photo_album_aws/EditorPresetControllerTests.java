package net.samitkumar.photo_album_aws;

import net.samitkumar.photo_album_aws.users.CurrentUser;
import net.samitkumar.photo_album_aws.controller.EditorPresetController;
import net.samitkumar.photo_album_aws.controller.EditorPresetController.*;
import net.samitkumar.photo_album_aws.repository.InMemoryAlbumRepository;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class EditorPresetControllerTests {
    private final InMemoryAlbumRepository repository = new InMemoryAlbumRepository();
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new EditorPresetController(repository, CurrentUser.local())).build();

    private Look look() {
        var adjustments = new HashMap<String, Double>();
        for (String key : List.of("exposure", "brightness", "contrast", "highlights", "shadows", "saturation", "vibrance", "warmth", "tint", "clarity", "fade", "sharpen", "denoise", "grain", "blur", "vignette")) adjustments.put(key, 0d);
        var colors = new HashMap<String, Mixer>();
        for (String key : List.of("red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta")) colors.put(key, new Mixer(0d, 0d, 0d));
        return new Look(2, adjustments, new Filter("none", 100d), new Auto(false, 100d), new Levels(10d, 240d, 1.2), List.of(0d, 50d, 128d, 210d, 255d), colors);
    }
    private String body(String name, Look look) { return PhotoHistory.JSON.writeValueAsString(new CreatePreset(name, look)); }

    @Test void presetsRoundTripOverHttpAndDeleteIdempotentlyWithoutAlbumRows() throws Exception {
        var result = mvc.perform(post("/api/editor-presets").contentType("application/json").content(body("  Summer  ", look())))
                .andExpect(status().isCreated()).andReturn();
        var saved = PhotoHistory.JSON.readValue(result.getResponse().getContentAsString(), Preset.class);
        assertEquals("Summer", saved.name()); assertEquals(look(), saved.look());
        assertNotNull(saved.createdAt()); assertTrue(repository.findAll(CurrentUser.DEFAULT_LIBRARY).isEmpty());
        mvc.perform(get("/api/editor-presets")).andExpect(status().isOk()).andExpect(jsonPath("$[0].id").value(saved.id().toString()))
                .andExpect(jsonPath("$[0].look.levels.gamma").value(1.2));
        mvc.perform(delete("/api/editor-presets/" + saved.id())).andExpect(status().isNoContent());
        mvc.perform(delete("/api/editor-presets/" + saved.id())).andExpect(status().isNoContent());
        mvc.perform(get("/api/editor-presets")).andExpect(content().json("[]"));
    }

    @Test void invalidPresetsNeverReachStorage() throws Exception {
        var look = look();
        for (String name : List.of("", "  ", "x".repeat(61))) mvc.perform(post("/api/editor-presets").contentType("application/json").content(body(name, look))).andExpect(status().isBadRequest());
        mvc.perform(post("/api/editor-presets").contentType("application/json").content(body("Broken", null))).andExpect(status().isBadRequest());
        for (Levels levels : List.of(new Levels(250d, 20d, 1d), new Levels(0d, 255d, 0d), new Levels(null, 255d, 1d))) {
            var invalid = new Look(2, look.adjust(), look.filter(), look.auto(), levels, look.curve(), look.hsl());
            mvc.perform(post("/api/editor-presets").contentType("application/json").content(body("Broken", invalid))).andExpect(status().isBadRequest());
        }
        look.adjust().put("exposure", 101d);
        mvc.perform(post("/api/editor-presets").contentType("application/json").content(body("Broken", look))).andExpect(status().isBadRequest());
        assertTrue(repository.listPreferences(CurrentUser.DEFAULT_LIBRARY, "PRESET#").isEmpty());
    }
}
