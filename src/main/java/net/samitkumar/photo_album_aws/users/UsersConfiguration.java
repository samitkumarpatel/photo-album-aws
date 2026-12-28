package net.samitkumar.photo_album_aws.users;

import net.samitkumar.photo_album_aws.repository.AlbumRepository;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.cognitoidentityprovider.CognitoIdentityProviderClient;
import software.amazon.awssdk.services.sesv2.SesV2Client;

import java.util.Map;

@Configuration(proxyBeanMethods = false)
class UsersConfiguration {

    /** On Lambda an unset mode means {@code gateway}, so a missing setting closes the API instead of opening it. */
    @Bean
    CurrentUser currentUser(@Value("${spring.application.auth.mode:}") String mode,
                            @Value("${spring.application.auth.default-library-user-id:}") String defaultLibraryUserId,
                            @Value("${AWS_LAMBDA_FUNCTION_NAME:}") String lambdaFunction,
                            ObjectProvider<UserDirectory> users) {
        String effective = !mode.isBlank() ? mode : lambdaFunction.isBlank() ? "local" : "gateway";
        return switch (effective) {
            case "local" -> CurrentUser.local();
            case "gateway" -> new GatewayUser(defaultLibraryUserId, () -> users.stream().findFirst().map(UserDirectory::emails).orElse(Map.of()));
            default -> throw new IllegalStateException("spring.application.auth.mode must be local or gateway, not " + mode);
        };
    }

    @Bean
    WebMvcConfigurer accessConfigurer(CurrentUser currentUser, AlbumRepository repository) {
        return new WebMvcConfigurer() {
            @Override public void addInterceptors(InterceptorRegistry registry) {
                // Share links check their own token; local upload URLs carry a signature.
                registry.addInterceptor(new AccessInterceptor(currentUser, repository))
                        .addPathPatterns("/api/**").excludePathPatterns("/api/shared/**", "/api/uploads/**");
            }
        };
    }

    @Bean
    @ConditionalOnExpression("!'${spring.application.auth.user-pool-id:}'.isBlank()")
    UserDirectory userDirectory(@Value("${spring.application.auth.user-pool-id}") String userPoolId,
                                @Value("${spring.cloud.aws.region.static}") String region) {
        return new UserDirectory(CognitoIdentityProviderClient.builder().region(Region.of(region)).build(),
                SesV2Client.builder().region(Region.of(region)).build(), userPoolId);
    }
}
