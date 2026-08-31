package com.luenthai.tos.identity.common.config;

import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcLoginFailureHandler;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcLoginSuccessHandler;
import com.luenthai.tos.identity.common.error.ProblemResponseWriter;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.CookieWriteRequestMatcher;
import com.luenthai.tos.identity.common.security.IdentityAccessDeniedHandler;
import com.luenthai.tos.identity.common.security.MustChangePasswordFilter;
import com.luenthai.tos.identity.common.security.SessionAuthenticationFilter;
import java.util.List;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizationRequestResolver;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.session.NullAuthenticatedSessionStrategy;
import org.springframework.security.web.authentication.session.SessionAuthenticationStrategy;
import org.springframework.security.web.csrf.CsrfFilter;
import org.springframework.security.web.csrf.CookieCsrfTokenRepository;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

/**
 * 无状态 HTTP 安全配置；身份事实来自 MySQL opaque 会话，不创建容器 HttpSession。
 */
@Configuration
public class SecurityConfig {

    /**
     * 使用可升级格式的 BCrypt DelegatingPasswordEncoder。
     */
    @Bean
    public PasswordEncoder passwordEncoder() {
        return PasswordEncoderFactories.createDelegatingPasswordEncoder();
    }

    /**
     * 配置 API 权限、CSRF、CORS 与统一安全错误。
     */
    @Bean
    public SecurityFilterChain securityFilterChain(
            HttpSecurity http,
            SessionAuthenticationFilter sessionAuthenticationFilter,
            MustChangePasswordFilter mustChangePasswordFilter,
            IdentityAccessDeniedHandler accessDeniedHandler,
            ProblemResponseWriter problemWriter,
            CorsConfigurationSource corsConfigurationSource,
            ObjectProvider<ClientRegistrationRepository> clientRegistrationRepositoryProvider,
            ObjectProvider<OAuth2AuthorizationRequestResolver> authorizationRequestResolverProvider,
            EnterpriseOidcLoginSuccessHandler oidcLoginSuccessHandler,
            EnterpriseOidcLoginFailureHandler oidcLoginFailureHandler
    ) throws Exception {
        CookieCsrfTokenRepository csrfRepository = CookieCsrfTokenRepository.withHttpOnlyFalse();
        csrfRepository.setCookieName("XSRF-TOKEN");
        csrfRepository.setHeaderName("X-XSRF-TOKEN");
        http
                .sessionManagement(session -> session
                        .sessionCreationPolicy(SessionCreationPolicy.STATELESS)
                        // 身份由 SessionAuthenticationFilter 从数据库 opaque 会话恢复，登录/改密时
                        // 已由 AuthService 自行轮换令牌。禁止默认策略把每次恢复都当成一次新登录，
                        // 否则 Spring 会在每个已认证请求后清除 CSRF Cookie。
                        .sessionAuthenticationStrategy(opaqueSessionAuthenticationStrategy()))
                .requestCache(cache -> cache.disable())
                .securityContext(context -> context.requireExplicitSave(false))
                .cors(cors -> cors.configurationSource(corsConfigurationSource))
                .csrf(csrf -> csrf
                        .csrfTokenRepository(csrfRepository)
                        // CsrfConfigurer 默认还会注册自己的认证后清理策略；自有 opaque 会话
                        // 每次请求都会重新恢复 Authentication，必须同步替换，否则每次写请求后
                        // 都会轮换 XSRF-TOKEN，导致紧随其后的上传/删除先返回 403。
                        .sessionAuthenticationStrategy(opaqueSessionAuthenticationStrategy())
                        .ignoringRequestMatchers(
                                "/api/v1/internal/cloud-drive/sso/exchange",
                                "/api/v1/internal/cloud-drive/sso/link",
                                "/api/v1/internal/cloud-drive/sso/avatar/**",
                                "/api/v1/internal/cloud-drive/groups",
                                "/api/v1/internal/cloud-drive/groups/**",
                                "/api/v1/internal/notifications",
                                "/api/v1/internal/events/file-uploaded",
                                "/api/v1/device-pairings",
                                "/api/v1/device-pairings/token",
                                 "/api/v1/helper-auth/challenges",
                                 "/api/v1/helper-auth/tokens",
                                 "/api/v1/helper-auth/recovery-challenges",
                                 "/api/v1/helper-auth/recovery-tokens",
                                 "/api/v1/internal/helper-tokens/introspect"
                        )
                        .requireCsrfProtectionMatcher(new CookieWriteRequestMatcher()))
                .authorizeHttpRequests(authorize -> authorize
                        .requestMatchers(
                                "/actuator/health/**",
                                "/api/v1/auth/capabilities",
                                "/api/v1/auth/csrf",
                                "/api/v1/auth/login",
                                "/api/v1/auth/email-login",
                                "/api/v1/auth/email-login/code",
                                "/api/v1/auth/registration/code",
                                "/api/v1/auth/register",
                                "/api/v1/auth/password-reset/code",
                                "/api/v1/auth/password-reset/confirm",
                                "/oauth2/authorization/**",
                                "/login/oauth2/code/**",
                                "/api/v1/internal/cloud-drive/sso/exchange",
                                "/api/v1/internal/cloud-drive/sso/link",
                                "/api/v1/internal/cloud-drive/sso/avatar/**",
                                "/api/v1/internal/cloud-drive/groups",
                                "/api/v1/internal/cloud-drive/groups/**",
                                "/api/v1/internal/notifications",
                                "/api/v1/internal/events/file-uploaded",
                                "/api/v1/internal/helper-tokens/introspect"
                        ).permitAll()
                        .requestMatchers(HttpMethod.POST,
                                "/api/v1/device-pairings",
                                "/api/v1/device-pairings/token",
                                 "/api/v1/helper-auth/challenges",
                                 "/api/v1/helper-auth/tokens",
                                 "/api/v1/helper-auth/recovery-challenges",
                                 "/api/v1/helper-auth/recovery-tokens"
                         ).permitAll()
                        .requestMatchers("/api/v1/admin/**").hasAuthority(PermissionCode.IAM_USER_MANAGE)
                        .requestMatchers(
                                "/api/v1/devices/**",
                                "/api/v1/profile/devices/**",
                                "/api/v1/device-pairings/authorization",
                                "/api/v1/device-pairings/approve",
                                "/api/v1/device-pairings/reject"
                        ).hasAuthority(PermissionCode.DEVICE_SELF_MANAGE)
                        .requestMatchers(
                                "/api/v1/navigation/cloud-drive",
                                "/api/v1/navigation/cloud-drive/**"
                        ).authenticated()
                        .requestMatchers("/api/v1/navigation/portal").hasAuthority(PermissionCode.TOS_PORTAL_USE)
                        .requestMatchers("/api/v1/**").authenticated()
                        .anyRequest().denyAll())
                .exceptionHandling(exceptions -> exceptions
                        .authenticationEntryPoint((request, response, exception) -> problemWriter.write(
                                request, response, 401, ErrorCode.AUTHENTICATION_REQUIRED, "请先登录"
                        ))
                        .accessDeniedHandler(accessDeniedHandler))
                .httpBasic(basic -> basic.disable())
                .formLogin(form -> form.disable())
                .logout(logout -> logout.disable())
                .addFilterBefore(sessionAuthenticationFilter, CsrfFilter.class)
                .addFilterAfter(mustChangePasswordFilter, SessionAuthenticationFilter.class);
        if (clientRegistrationRepositoryProvider.getIfAvailable() != null) {
            http.oauth2Login(oauth2 -> {
                OAuth2AuthorizationRequestResolver resolver =
                        authorizationRequestResolverProvider.getIfAvailable();
                if (resolver != null) {
                    oauth2.authorizationEndpoint(endpoint ->
                            endpoint.authorizationRequestResolver(resolver));
                }
                oauth2.successHandler(oidcLoginSuccessHandler)
                        .failureHandler(oidcLoginFailureHandler);
            });
        }
        return http.build();
    }

    /**
     * 自有 opaque 会话不使用容器 HttpSession，也不需要 Spring 再做一次会话固定攻击防护。
     * 令牌轮换由认证服务完成；此策略只阻止重复清除浏览器 CSRF Cookie。
     */
    @Bean
    public SessionAuthenticationStrategy opaqueSessionAuthenticationStrategy() {
        return new NullAuthenticatedSessionStrategy();
    }

    /**
     * 只接受环境变量列出的完整 Origin，不允许通配符与凭据组合。
     */
    @Bean
    public CorsConfigurationSource corsConfigurationSource(IdentityProperties properties) {
        List<String> origins = properties.cors().allowedOrigins().stream()
                .map(String::trim)
                .filter(value -> !value.isBlank())
                .peek(value -> {
                    if (value.contains("*")) {
                        throw new IllegalStateException("CORS allowlist must not contain wildcards");
                    }
                })
                .toList();
        CorsConfiguration configuration = new CorsConfiguration();
        configuration.setAllowedOrigins(origins);
        configuration.setAllowCredentials(true);
        configuration.setAllowedMethods(List.of("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"));
        configuration.setAllowedHeaders(List.of("Content-Type", "Authorization", "X-XSRF-TOKEN", "X-TOS-Client"));
        configuration.setMaxAge(3600L);
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/**", configuration);
        return source;
    }
}
