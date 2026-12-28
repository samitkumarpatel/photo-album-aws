package net.samitkumar.photo_album_aws.users;

import com.amazonaws.serverless.proxy.RequestReader;
import com.amazonaws.serverless.proxy.model.HttpApiV2AuthorizerMap;
import com.amazonaws.serverless.proxy.model.HttpApiV2JwtAuthorizer;
import com.amazonaws.serverless.proxy.model.HttpApiV2ProxyRequestContext;
import net.samitkumar.photo_album_aws.controller.AlbumController.Album;
import net.samitkumar.photo_album_aws.controller.AlbumController.Photo;
import net.samitkumar.photo_album_aws.controller.AlbumController.PhotoStatus;
import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

import java.time.Instant;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** Who may reach what, over the real routes. Requests carry claims the way the Lambda adapter delivers them. */
@SpringBootTest(properties = {"spring.application.auth.mode=gateway", "spring.application.auth.default-library-user-id=first-admin",
        "spring.application.auth.user-pool-id=eu-north-1_Test"})
class LibraryAccessTests {
    @Autowired WebApplicationContext context;
    @Autowired AlbumRepository repository;
    @Autowired @Qualifier("requestMappingHandlerMapping") RequestMappingHandlerMapping mappings;
    @MockitoBean UserDirectory users;

    private MockMvc mvc() { return MockMvcBuilders.webAppContextSetup(context).build(); }

    private static MockHttpServletRequestBuilder as(MockHttpServletRequestBuilder request, String sub, String groups) {
        var claims = new HashMap<String, String>(Map.of("sub", sub));
        if (groups != null) claims.put("cognito:groups", groups);
        var jwt = new HttpApiV2JwtAuthorizer(); jwt.setClaims(claims);
        var authorizer = new HttpApiV2AuthorizerMap(); authorizer.putJwtAuthorizer(jwt);
        var gateway = new HttpApiV2ProxyRequestContext(); gateway.setAuthorizer(authorizer);
        return request.requestAttr(RequestReader.HTTP_API_CONTEXT_PROPERTY, gateway);
    }
    private Album album(String owner) {
        var album = new Album(UUID.randomUUID(), "Album of " + owner, "", Instant.now(), List.of());
        repository.create(owner, album);
        return album;
    }

    private record Route(HttpMethod method, String pattern, String contentType) {}
    /** Every API route except those that check their own token or signature. */
    private List<Route> protectedRoutes() {
        var routes = new ArrayList<Route>();
        mappings.getHandlerMethods().keySet().forEach(info -> info.getPatternValues().forEach(pattern -> {
            if (!pattern.startsWith("/api") || pattern.startsWith("/api/shared/") || pattern.startsWith("/api/uploads/")) return;
            info.getMethodsCondition().getMethods().forEach(method -> routes.add(new Route(method.asHttpMethod(), pattern,
                    info.getConsumesCondition().isEmpty() ? "application/json" : info.getConsumesCondition().getConsumableMediaTypes().iterator().next().toString())));
        }));
        assertTrue(routes.size() > 25, "Expected the whole API, found " + routes);
        return routes;
    }
    private static String url(String pattern, UUID albumId) {
        return pattern.replace("{albumId}", albumId.toString()).replaceAll("\\{[^}]+}", UUID.randomUUID().toString());
    }

    @Test void everyRouteNeedsAUserAndIgnoresIdentityHeaders() throws Exception {
        var album = album("alice");
        for (var route : protectedRoutes())
            mvc().perform(request(route.method(), url(route.pattern(), album.id())).contentType(route.contentType()).header("Authorization", "Bearer forged").header("sub", "alice"))
                    .andExpect(result -> assertEquals(401, result.getResponse().getStatus(), route.toString()));
    }

    @Test void everyAlbumRouteHidesOtherPeoplesAlbumsEvenFromAdmins() throws Exception {
        var album = album("alice");
        int checked = 0;
        for (var route : protectedRoutes()) {
            if (!route.pattern().contains("{albumId}")) continue;
            checked++;
            mvc().perform(as(request(route.method(), url(route.pattern(), album.id())).contentType(route.contentType()), "bob", "[admin]"))
                    .andExpect(result -> assertEquals(404, result.getResponse().getStatus(), route.toString()));
        }
        assertTrue(checked > 15, "Only " + checked + " album routes were checked");
        mvc().perform(as(get("/api/albums/" + album.id()), "alice", null)).andExpect(status().isOk());
    }

    @Test void albumsNamedInABodyMustBelongToTheCaller() throws Exception {
        var foreign = album("alice"); var own = album("bob");
        var photo = new Photo(UUID.randomUUID(), "a.jpg", "image/jpeg", 1, "originals/a", Instant.now(), null, PhotoStatus.READY, null, null, null, null, null);
        repository.addPhoto(foreign.id(), photo); repository.addPhoto(own.id(), photo);
        mvc().perform(as(post("/api/albums/from-selection"), "bob", null).contentType("application/json")
                .content("{\"name\":\"Copy\",\"items\":[{\"albumId\":\"" + foreign.id() + "\",\"photoId\":\"" + photo.id() + "\"}]}"))
                .andExpect(status().isNotFound());
        for (String mode : List.of("copy", "move"))
            mvc().perform(as(post("/api/albums/" + own.id() + "/photos/" + photo.id() + "/transfer"), "bob", null).contentType("application/json")
                    .content("{\"destinationAlbumId\":\"" + foreign.id() + "\",\"mode\":\"" + mode + "\",\"version\":1}"))
                    .andExpect(status().isNotFound());
        assertEquals(1, repository.findById(foreign.id()).orElseThrow().photos().size());
        assertEquals(List.of(own.id()), repository.findAll("bob").stream().map(Album::id).toList());
    }

    @Test void listsTrashAndPresetsAreSeparateAndTheFirstAdminKeepsTheOriginalLibrary() throws Exception {
        var original = album(CurrentUser.DEFAULT_LIBRARY); var carols = album("carol");
        mvc().perform(as(get("/api/albums"), "first-admin", "[admin]")).andExpect(jsonPath("$[*].id").value(org.hamcrest.Matchers.hasItem(original.id().toString())))
                .andExpect(jsonPath("$[*].id").value(org.hamcrest.Matchers.not(org.hamcrest.Matchers.hasItem(carols.id().toString()))));
        mvc().perform(as(get("/api/albums"), "carol", null)).andExpect(jsonPath("$.length()").value(1));
        mvc().perform(as(post("/api/albums"), "dave", null).contentType("application/json").content("{\"name\":\"Mine\"}")).andExpect(status().is2xxSuccessful());
        assertEquals(1, repository.findAll("dave").size());
        repository.putPreference("carol", "PRESET#x", "not json");
        mvc().perform(as(get("/api/editor-presets"), "dave", null)).andExpect(content().json("[]"));
        mvc().perform(as(delete("/api/trash/" + UUID.randomUUID()), "dave", null)).andExpect(status().isNotFound());
        repository.deletePreference("carol", "PRESET#x");
    }

    @Test void onlyAdminsManagePeople() throws Exception {
        for (String groups : Arrays.asList(null, "[]", "[editors]", "[not-admin]", "[administrators]"))
            for (var route : protectedRoutes())
                if (route.pattern().startsWith("/api/admin"))
                    mvc().perform(as(request(route.method(), url(route.pattern(), UUID.randomUUID())), "bob", groups))
                            .andExpect(result -> assertEquals(403, result.getResponse().getStatus(), route + " " + groups));
        verifyNoInteractions(users);
        when(users.list()).thenReturn(List.of());
        mvc().perform(as(get("/api/admin/users"), "first-admin", "[editors admin]")).andExpect(status().isOk());
    }

    @Test void adminInputIsNormalizedAndSelfOrOwnersOfAlbumsAreNotRemoved() throws Exception {
        for (String bad : List.of("", "x", "a@b", "a b@example.com", "a@example.com,b@example.com"))
            mvc().perform(as(post("/api/admin/users"), "first-admin", "[admin]").contentType("application/json").content("{\"email\":\"" + bad + "\"}")).andExpect(status().isBadRequest());
        mvc().perform(as(post("/api/admin/users"), "first-admin", "[admin]").contentType("application/json").content("{\"email\":\" New@Example.COM \"}")).andExpect(status().isCreated());
        verify(users).add("new@example.com");
        mvc().perform(as(delete("/api/admin/users/first-admin"), "first-admin", "[admin]")).andExpect(status().isConflict());
        mvc().perform(as(put("/api/admin/users/first-admin/enabled"), "first-admin", "[admin]").contentType("application/json").content("{\"enabled\":false}")).andExpect(status().isConflict());
        var erins = album("erin"); album(CurrentUser.DEFAULT_LIBRARY);
        repository.setAlbumDeleted(erins.id(), false, true);
        mvc().perform(as(delete("/api/admin/users/erin"), "first-admin", "[admin]")).andExpect(status().isConflict());
        mvc().perform(as(delete("/api/admin/users/first-admin"), "second-admin", "[admin]")).andExpect(status().isConflict());
        verify(users, never()).remove(any());
        mvc().perform(as(delete("/api/admin/users/frank"), "first-admin", "[admin]")).andExpect(status().isNoContent());
        verify(users).remove("frank");
    }
}
