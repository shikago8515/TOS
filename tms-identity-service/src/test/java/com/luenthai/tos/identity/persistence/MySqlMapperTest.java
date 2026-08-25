package com.luenthai.tos.identity.persistence;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.cookie;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.organization.mapper.TenantMapper;
import com.luenthai.tos.identity.organization.model.TenantRecord;
import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.auth.model.IssuedSession;
import com.luenthai.tos.identity.auth.service.SessionService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.RoleCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.mapper.PersonalNotificationMapper;
import com.luenthai.tos.identity.notification.model.PersonalNotificationRecord;
import com.luenthai.tos.identity.navigation.mapper.CloudDriveGroupMapper;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupFileRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupRecord;
import com.luenthai.tos.identity.profile.dto.ProfileUpdateRequest;
import com.luenthai.tos.identity.profile.mapper.ProfileMapper;
import com.luenthai.tos.identity.profile.service.ProfileCommandService;
import com.luenthai.tos.identity.profile.service.ProfileQueryService;
import com.luenthai.tos.identity.user.dto.UserCreateRequest;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.dto.UserStatusRequest;
import com.luenthai.tos.identity.user.dto.UserUpdateRequest;
import com.luenthai.tos.identity.user.mapper.RoleMapper;
import com.luenthai.tos.identity.user.mapper.UserMapper;
import com.luenthai.tos.identity.user.mapper.WorkspaceMapper;
import com.luenthai.tos.identity.user.service.UserCommandService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import jakarta.servlet.http.Cookie;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.filter.ForwardedHeaderFilter;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.mysql.MySQLContainer;

/**
 * Flyway、MyBatis XML 与 MyBatis-Plus 在真实 MySQL 上的集成测试；无 Docker 环境自动跳过。
 */
@Testcontainers(disabledWithoutDocker = true)
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.MOCK,
        properties = {
                "identity.bootstrap.username=integration-admin",
                "identity.bootstrap.email=integration-admin@example.test",
                "identity.bootstrap.password=StrongPassw0rd!",
                "identity.bootstrap.display-name=Integration Admin",
                "identity.gateway.secret=01234567890123456789012345678901",
                "identity.verification.hmac-secret=01234567890123456789012345678901",
                "identity.navigation.portal-url=https://tos.integration.test/",
                "identity.navigation.cloud-drive-url=https://cloud.integration.test/"
        }
)
class MySqlMapperTest {

    @Container
    static final MySQLContainer MYSQL = new MySQLContainer("mysql:8.4")
            .withDatabaseName("tos_identity")
            .withUsername("tos_identity")
            .withPassword("integration-only");

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::getJdbcUrl);
        registry.add("spring.datasource.username", MYSQL::getUsername);
        registry.add("spring.datasource.password", MYSQL::getPassword);
    }

    private final TenantMapper tenantMapper;
    private final RoleMapper roleMapper;
    private final UserMapper userMapper;
    private final WorkspaceMapper workspaceMapper;
    private final UserCommandService userCommandService;
    private final UserQueryService userQueryService;
    private final ProfileMapper profileMapper;
    private final ProfileCommandService profileCommandService;
    private final ProfileQueryService profileQueryService;
    private final PersonalNotificationMapper personalNotificationMapper;
    private final CloudDriveGroupMapper cloudDriveGroupMapper;
    private final SessionService sessionService;
    private final JdbcTemplate jdbcTemplate;
    private final WebApplicationContext webApplicationContext;
    private MockMvc mockMvc;

    @Autowired
    MySqlMapperTest(
            TenantMapper tenantMapper,
            RoleMapper roleMapper,
            UserMapper userMapper,
            WorkspaceMapper workspaceMapper,
            UserCommandService userCommandService,
            UserQueryService userQueryService,
            ProfileMapper profileMapper,
            ProfileCommandService profileCommandService,
            ProfileQueryService profileQueryService,
            PersonalNotificationMapper personalNotificationMapper,
            CloudDriveGroupMapper cloudDriveGroupMapper,
            SessionService sessionService,
            JdbcTemplate jdbcTemplate,
            WebApplicationContext webApplicationContext
    ) {
        this.tenantMapper = tenantMapper;
        this.roleMapper = roleMapper;
        this.userMapper = userMapper;
        this.workspaceMapper = workspaceMapper;
        this.userCommandService = userCommandService;
        this.userQueryService = userQueryService;
        this.profileMapper = profileMapper;
        this.profileCommandService = profileCommandService;
        this.profileQueryService = profileQueryService;
        this.personalNotificationMapper = personalNotificationMapper;
        this.cloudDriveGroupMapper = cloudDriveGroupMapper;
        this.sessionService = sessionService;
        this.jdbcTemplate = jdbcTemplate;
        this.webApplicationContext = webApplicationContext;
    }

    @BeforeEach
    void setUpMockMvc() {
        mockMvc = MockMvcBuilders.webAppContextSetup(webApplicationContext)
                .addFilters(new ForwardedHeaderFilter())
                .apply(springSecurity())
                .build();
    }

    @Test
    @Order(1)
    void flywaySeedsTenantRolesAndPermissions() {
        assertNotNull(tenantMapper.selectById("00000000-0000-0000-0000-000000000001"));
        assertEquals(3, roleMapper.selectAllRoles().size());
        assertEquals(3, roleMapper.selectPermissionsByRoleCode("PLATFORM_ADMIN").size());
        assertEquals(6, workspaceMapper.selectEnabledWorkspaces().size());
        org.junit.jupiter.api.Assertions.assertTrue(
                userMapper.selectByUsernameForUpdate("integration-admin").isMustChangePassword()
        );
    }

    @Test
    @Order(2)
    void publicCapabilitiesExposeOnlyStableFeatureFlags() throws Exception {
        mockMvc.perform(get("/api/v1/auth/capabilities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.registrationEnabled").value(false))
                .andExpect(jsonPath("$.passwordResetEnabled").value(true))
                .andExpect(jsonPath("$.emailCodeLoginEnabled").value(true))
                .andExpect(jsonPath("$.smtp").doesNotExist())
                .andExpect(jsonPath("$.redis").doesNotExist());
    }

    @Test
    @Order(3)
    void browserIsCookieOnlyAndOnlyRealElectronBearerBypassesCsrf() throws Exception {
        MvcResult csrf = mockMvc.perform(get("/api/v1/auth/csrf"))
                .andExpect(status().isOk())
                .andExpect(cookie().exists("XSRF-TOKEN"))
                .andExpect(jsonPath("$.headerName").value("X-XSRF-TOKEN"))
                .andReturn();
        String csrfToken = com.jayway.jsonpath.JsonPath.read(csrf.getResponse().getContentAsString(), "$.token");
        Cookie csrfCookie = csrf.getResponse().getCookie("XSRF-TOKEN");

        MvcResult browserLogin = mockMvc.perform(post("/api/v1/auth/login")
                        .cookie(csrfCookie)
                        .header("X-XSRF-TOKEN", csrfToken)
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("""
                                {"username":"integration-admin","password":"StrongPassw0rd!","rememberMe":false}
                                """))
                .andExpect(status().isOk())
                .andExpect(cookie().exists("__Host-TOS_SESSION"))
                .andExpect(cookie().httpOnly("__Host-TOS_SESSION", true))
                .andExpect(cookie().secure("__Host-TOS_SESSION", true))
                .andExpect(jsonPath("$.tokenType").value("Bearer"))
                .andExpect(jsonPath("$.accessToken").doesNotExist())
                .andExpect(jsonPath("$.user.mustChangePassword").value(true))
                .andReturn();

        Cookie browserSession = browserLogin.getResponse().getCookie("__Host-TOS_SESSION");
        mockMvc.perform(post("/api/v1/auth/logout").cookie(browserSession))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("Authorization", "Bearer " + browserSession.getValue()))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("Authorization", "Bearer invalid-forged-token-that-is-long-enough-123456"))
                .andExpect(status().isForbidden());

        mockMvc.perform(get("/api/v1/navigation/cloud-drive")
                        .cookie(browserSession)
                        .header("X-Forwarded-Prefix", "/tos/identity-api"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.errorCode").value("PASSWORD_CHANGE_REQUIRED"));

        MvcResult prefixedCsrf = mockMvc.perform(get("/api/v1/auth/csrf")
                        .cookie(browserSession)
                        .header("X-Forwarded-Prefix", "/tos/identity-api"))
                .andExpect(status().isOk())
                .andReturn();
        String prefixedToken = com.jayway.jsonpath.JsonPath.read(
                prefixedCsrf.getResponse().getContentAsString(), "$.token"
        );
        MvcResult passwordChanged = mockMvc.perform(post("/api/v1/auth/change-password")
                        .cookie(browserSession, prefixedCsrf.getResponse().getCookie("XSRF-TOKEN"))
                        .header("X-XSRF-TOKEN", prefixedToken)
                        .header("X-Forwarded-Prefix", "/tos/identity-api")
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("""
                                {"currentPassword":"StrongPassw0rd!","newPassword":"ChangedPassw0rd!",
                                 "rememberMe":false}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accessToken").doesNotExist())
                .andReturn();

        Cookie changedBrowserSession = passwordChanged.getResponse().getCookie("__Host-TOS_SESSION");
        MvcResult authenticatedCsrf = mockMvc.perform(get("/api/v1/auth/csrf")
                        .cookie(changedBrowserSession))
                .andExpect(status().isOk())
                .andExpect(cookie().exists("XSRF-TOKEN"))
                .andReturn();
        String authenticatedCsrfToken = com.jayway.jsonpath.JsonPath.read(
                authenticatedCsrf.getResponse().getContentAsString(), "$.token"
        );
        Cookie authenticatedCsrfCookie = authenticatedCsrf.getResponse().getCookie("XSRF-TOKEN");
        // 数据库 opaque 会话会在每个请求中恢复 Authentication。容器会话策略不得把它
        // 误判为一次新登录并清除 CSRF Cookie，否则下一个头像 PUT 会先返回 403。
        for (int attempt = 0; attempt < 2; attempt++) {
            mockMvc.perform(patch("/api/v1/profile")
                            .cookie(changedBrowserSession, authenticatedCsrfCookie)
                            .header("X-XSRF-TOKEN", authenticatedCsrfToken)
                            .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                            .content("{}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(cookie().doesNotExist("XSRF-TOKEN"));
        }

        MvcResult secondCsrf = mockMvc.perform(get("/api/v1/auth/csrf"))
                .andExpect(status().isOk())
                .andReturn();
        String secondToken = com.jayway.jsonpath.JsonPath.read(
                secondCsrf.getResponse().getContentAsString(), "$.token"
        );
        MvcResult electronLogin = mockMvc.perform(post("/api/v1/auth/login")
                        .cookie(secondCsrf.getResponse().getCookie("XSRF-TOKEN"))
                        .header("X-XSRF-TOKEN", secondToken)
                        .header("X-TOS-Client", "ELECTRON")
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("""
                                {"username":"integration-admin@example.test","password":"ChangedPassw0rd!","rememberMe":false}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accessToken").isNotEmpty())
                .andExpect(jsonPath("$.user.username").value("integration-admin"))
                .andReturn();
        String electronToken = com.jayway.jsonpath.JsonPath.read(
                electronLogin.getResponse().getContentAsString(), "$.accessToken"
        );
        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("Authorization", "Bearer " + electronToken))
                .andExpect(status().isNoContent());
    }

    @Test
    @Order(4)
    void concurrentDisableAndDowngradeAlwaysLeaveOneEnabledPlatformAdmin() throws Exception {
        UserResponse bootstrap = userQueryService.requireUser(
                userMapper.selectByUsernameForUpdate("integration-admin").getUserId()
        );
        UserResponse second = userCommandService.createUser(
                new UserCreateRequest(
                        "concurrent-admin", "concurrent-admin@example.test", "Concurrent Admin",
                        "00000000-0000-0000-0000-000000000001",
                        Set.of(RoleCode.PLATFORM_ADMIN.name()), Set.of("jessica", "jane"),
                        "AnotherStr0ngPass!"
                ),
                actor(), audit("create-second-admin")
        );
        assertEquals(List.of("jessica", "jane"), second.workspaceCodes());

        List<Throwable> disableResults = runConcurrently(
                () -> userCommandService.changeStatus(
                        bootstrap.id(), new UserStatusRequest(false, bootstrap.version()),
                        actor(), audit("disable-bootstrap")
                ),
                () -> userCommandService.changeStatus(
                        second.id(), new UserStatusRequest(false, second.version()),
                        actor(), audit("disable-second")
                )
        );
        assertOneProtected(disableResults);
        assertEquals(1, roleMapper.countEnabledPlatformAdmins());

        restoreEnabled(bootstrap.id());
        restoreEnabled(second.id());
        assertEquals(2, roleMapper.countEnabledPlatformAdmins());

        UserResponse refreshedBootstrap = userQueryService.requireUser(bootstrap.id());
        UserResponse refreshedSecond = userQueryService.requireUser(second.id());
        List<Throwable> downgradeResults = runConcurrently(
                () -> userCommandService.updateUser(
                        refreshedBootstrap.id(), downgradeRequest(refreshedBootstrap),
                        actor(), audit("downgrade-bootstrap")
                ),
                () -> userCommandService.updateUser(
                        refreshedSecond.id(), downgradeRequest(refreshedSecond),
                        actor(), audit("downgrade-second")
                )
        );
        assertOneProtected(downgradeResults);
        assertEquals(1, roleMapper.countEnabledPlatformAdmins());
    }

    @Test
    @Order(5)
    void profileMigrationSupportsOwnedUpdatesSessionsAndActivities() {
        UserResponse user = userQueryService.requireUser(
                userMapper.selectByUsernameForUpdate("integration-admin").getUserId()
        );
        IdentityPrincipal self = new IdentityPrincipal(
                user.id(), user.username(), user.tenantId(), user.tenantType(),
                user.roleCodes(), user.permissions(), false
        );

        var updated = profileCommandService.updateProfile(
                self, new ProfileUpdateRequest("Integration Profile", user.version()), audit("profile-update")
        );
        assertEquals("Integration Profile", updated.displayName());
        assertTrue(updated.version() > user.version());

        IssuedSession current = sessionService.create(
                user.id(), false, "BROWSER", new AuditContext("10.0.0.1", "Browser Current", "session-current")
        );
        IssuedSession other = sessionService.create(
                user.id(), true, "ELECTRON", new AuditContext("10.0.0.2", "TOS Desktop", "session-other")
        );
        String currentSessionId = sessionService.findActive(current.token()).getSessionId();
        String otherSessionId = sessionService.findActive(other.token()).getSessionId();

        var sessions = profileQueryService.sessions(self, currentSessionId);
        assertTrue(sessions.stream().anyMatch(session -> session.id().equals(currentSessionId) && session.current()));
        assertTrue(sessions.stream().anyMatch(session -> session.id().equals(otherSessionId)
                && "10.0.0.2".equals(session.sourceIp())));

        BusinessException protectedCurrent = org.junit.jupiter.api.Assertions.assertThrows(
                BusinessException.class,
                () -> profileCommandService.revokeSession(
                        self, currentSessionId, currentSessionId, audit("revoke-current")
                )
        );
        assertEquals(ErrorCode.CURRENT_SESSION_PROTECTED, protectedCurrent.getErrorCode());

        profileCommandService.revokeSession(self, currentSessionId, otherSessionId, audit("revoke-other"));
        assertFalse(profileQueryService.sessions(self, currentSessionId).stream()
                .anyMatch(session -> session.id().equals(otherSessionId)));
        assertTrue(profileMapper.selectActivitiesByUserId(user.id(), 20).stream()
                .anyMatch(activity -> "PROFILE_SESSION_REVOKED".equals(activity.getActionCode())));

        var sessionPlan = jdbcTemplate.queryForList("""
                EXPLAIN SELECT session_id, client_type, remember_me, source_ip, user_agent,
                               expires_at, last_seen_at, created_at
                FROM iam_session
                WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
                ORDER BY last_seen_at DESC, session_id DESC
                LIMIT 50
                """, user.id(), java.sql.Timestamp.from(java.time.Instant.now()));
        assertTrue(sessionPlan.stream().anyMatch(row -> {
            Object key = row.get("key");
            return key != null && String.valueOf(key).startsWith("idx_iam_session_user_");
        }));
    }

    @Test
    @Order(6)
    void personalNotificationMigrationEnforcesRecipientIsolationAndIdempotency() {
        UserResponse user = userQueryService.requireUser(
                userMapper.selectByUsernameForUpdate("integration-admin").getUserId()
        );
        PersonalNotificationRecord record = new PersonalNotificationRecord();
        record.setNotificationId("77777777-7777-7777-7777-777777777777");
        record.setTenantId(user.tenantId());
        record.setRecipientUserId(user.id());
        record.setEventKey("integration:event:1");
        record.setSourceType("INTEGRATION_TEST");
        record.setSourceId("run-1");
        record.setCategory("TASK");
        record.setSeverity("SUCCESS");
        record.setTitle("Integration notification");
        record.setMessage("Notification mapper integration test");
        record.setActionPath("/home");
        record.setOccurredAt(Instant.parse("2026-08-11T01:00:00Z"));

        assertEquals(1, personalNotificationMapper.insertIfAbsent(record));
        assertEquals(0, personalNotificationMapper.insertIfAbsent(record));
        assertEquals(1, personalNotificationMapper.selectFeed(
                user.tenantId(), user.id(), false, null, null, 10
        ).size());
        assertEquals(0, personalNotificationMapper.selectFeed(
                "99999999-9999-9999-9999-999999999999", user.id(), false, null, null, 10
        ).size());
        assertEquals(0, personalNotificationMapper.markRead(
                "99999999-9999-9999-9999-999999999999", user.id(), record.getNotificationId(), Instant.now()
        ));
        assertEquals(1, personalNotificationMapper.markRead(
                user.tenantId(), user.id(), record.getNotificationId(), Instant.now()
        ));
        assertEquals(0, personalNotificationMapper.countUnread(user.tenantId(), user.id()));
    }

    @Test
    @Order(7)
    void cloudDriveInvitationCountUsesThePendingStatusIndex() {
        UserResponse owner = userQueryService.requireUser(
                userMapper.selectByUsernameForUpdate("integration-admin").getUserId()
        );
        UserResponse invitee = userCommandService.createUser(
                new UserCreateRequest(
                        "invitation-badge-user", "invitation-badge@example.test", "Invitation Badge User",
                        owner.tenantId(), Set.of(RoleCode.TOS_BUSINESS.name()), Set.of("jessica"),
                        "InvitationStr0ngPass!"
                ),
                actor(), audit("create-invitation-badge-user")
        );
        CloudDriveGroupRecord group = new CloudDriveGroupRecord();
        group.setGroupId("99999999-9999-4999-8999-999999999999");
        group.setGroupName("邀请计数集成测试");
        group.setDescription("");
        group.setOwnerUserId(owner.id());
        group.setEnabled(true);
        assertEquals(1, cloudDriveGroupMapper.insertGroup(group));
        assertEquals(1, cloudDriveGroupMapper.insertMember(group.getGroupId(), owner.id(), "OWNER"));
        assertEquals(1, cloudDriveGroupMapper.upsertInvitation(
                group.getGroupId(), invitee.id(), owner.id()
        ));

        assertEquals(1L, cloudDriveGroupMapper.countInvitationsByUserId(invitee.id()));
        assertEquals(1, cloudDriveGroupMapper.updateInvitationStatus(
                group.getGroupId(), invitee.id(), "INVITED", "ACTIVE"
        ));
        assertEquals(0L, cloudDriveGroupMapper.countInvitationsByUserId(invitee.id()));

        var invitationCountPlan = jdbcTemplate.queryForList("""
                EXPLAIN SELECT COUNT(*)
                FROM iam_cloud_drive_group_member m
                INNER JOIN iam_cloud_drive_group g ON g.group_id = m.group_id
                WHERE m.user_id = ? AND m.membership_status = 'INVITED' AND g.enabled = 1
                """, invitee.id());
        assertTrue(invitationCountPlan.stream().anyMatch(row -> {
            Object key = row.get("key");
            Object possibleKeys = row.get("possible_keys");
            return key != null
                    && possibleKeys != null
                    && String.valueOf(possibleKeys).contains("idx_iam_cloud_drive_group_member_status");
        }));
    }

    @Test
    @Order(8)
    void cloudDriveFileNotificationClaimIsAtomicAndSurvivesRepeatedRegistration() {
        UserResponse owner = userQueryService.requireUser(
                userMapper.selectByUsernameForUpdate("integration-admin").getUserId()
        );
        CloudDriveGroupRecord group = new CloudDriveGroupRecord();
        group.setGroupId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
        group.setGroupName("文件通知幂等集成测试");
        group.setDescription("");
        group.setOwnerUserId(owner.id());
        group.setEnabled(true);
        assertEquals(1, cloudDriveGroupMapper.insertGroup(group));
        assertEquals(1, cloudDriveGroupMapper.insertMember(group.getGroupId(), owner.id(), "OWNER"));

        CloudDriveGroupFileRecord file = new CloudDriveGroupFileRecord();
        file.setGroupId(group.getGroupId());
        file.setExternalFileId("cloud-file-claim-1");
        file.setShareUri("cloudreve://claim-1@share");
        file.setFileName("packing-list.xlsx");
        file.setRelativePath("");
        file.setSizeBytes(4096L);
        file.setUploaderUserId(owner.id());
        assertEquals(1, cloudDriveGroupMapper.upsertFile(file));
        assertEquals(1, cloudDriveGroupMapper.claimFactoryNotification(
                group.getGroupId(), file.getExternalFileId()
        ));
        assertEquals(0, cloudDriveGroupMapper.claimFactoryNotification(
                group.getGroupId(), file.getExternalFileId()
        ));

        file.setSizeBytes(8192L);
        cloudDriveGroupMapper.upsertFile(file);
        assertEquals(0, cloudDriveGroupMapper.claimFactoryNotification(
                group.getGroupId(), file.getExternalFileId()
        ));
    }

    @Test
    @Order(9)
    void tenantMapperDeletesOnlyMatchingVersion() {
        TenantRecord tenant = new TenantRecord();
        tenant.setTenantId("88888888-8888-8888-8888-888888888888");
        tenant.setTenantCode("DELETE-TEST");
        tenant.setTenantName("删除测试组织");
        tenant.setTenantType("FACTORY");
        tenant.setEnabled(true);
        tenantMapper.insert(tenant);

        assertEquals(0, tenantMapper.deleteIfVersionMatches(tenant.getTenantId(), 99));
        assertEquals(1, tenantMapper.deleteIfVersionMatches(tenant.getTenantId(), 0));
        org.junit.jupiter.api.Assertions.assertNull(tenantMapper.selectById(tenant.getTenantId()));
    }

    private void restoreEnabled(String userId) {
        UserResponse user = userQueryService.requireUser(userId);
        if (!user.enabled()) {
            userCommandService.changeStatus(
                    userId, new UserStatusRequest(true, user.version()), actor(), audit("restore-admin")
            );
        }
    }

    private UserUpdateRequest downgradeRequest(UserResponse user) {
        return new UserUpdateRequest(
                user.username(), user.email(), user.displayName(), user.tenantId(),
                Set.of(RoleCode.TOS_BUSINESS.name()), Set.copyOf(user.workspaceCodes()), user.version()
        );
    }

    private List<Throwable> runConcurrently(Callable<?> first, Callable<?> second) throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<Throwable> firstResult = executor.submit(capture(first, ready, start));
            Future<Throwable> secondResult = executor.submit(capture(second, ready, start));
            assertTrue(ready.await(5, TimeUnit.SECONDS));
            start.countDown();
            return Arrays.asList(
                    firstResult.get(15, TimeUnit.SECONDS),
                    secondResult.get(15, TimeUnit.SECONDS)
            );
        } finally {
            executor.shutdownNow();
        }
    }

    private Callable<Throwable> capture(Callable<?> task, CountDownLatch ready, CountDownLatch start) {
        return () -> {
            ready.countDown();
            start.await(5, TimeUnit.SECONDS);
            try {
                task.call();
                return null;
            } catch (Throwable throwable) {
                return throwable;
            }
        };
    }

    private void assertOneProtected(List<Throwable> results) {
        assertEquals(1, results.stream().filter(java.util.Objects::isNull).count());
        List<Throwable> failures = results.stream().filter(java.util.Objects::nonNull).toList();
        assertEquals(1, failures.size());
        assertTrue(failures.getFirst() instanceof BusinessException);
        assertEquals(ErrorCode.LAST_ADMIN_PROTECTED, ((BusinessException) failures.getFirst()).getErrorCode());
    }

    private IdentityPrincipal actor() {
        return new IdentityPrincipal(
                "test-actor", "test-actor", "00000000-0000-0000-0000-000000000001", "HEADQUARTERS",
                List.of(RoleCode.PLATFORM_ADMIN.name()), List.of("iam.user.manage"), false
        );
    }

    private AuditContext audit(String traceId) {
        return new AuditContext("127.0.0.1", "mysql-concurrency-test", traceId);
    }
}
