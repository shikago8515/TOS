package com.luenthai.tos.identity.persistence;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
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
import com.luenthai.tos.identity.device.dto.DeviceChallengeCompleteRequest;
import com.luenthai.tos.identity.device.dto.DeviceChallengeResponse;
import com.luenthai.tos.identity.device.dto.DevicePairingAuthorizationRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingStartRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingStartResponse;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenResponse;
import com.luenthai.tos.identity.device.dto.HelperChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryResponse;
import com.luenthai.tos.identity.device.service.DeviceManagementService;
import com.luenthai.tos.identity.device.service.DevicePairingService;
import com.luenthai.tos.identity.device.service.HelperTokenService;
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
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Arrays;
import java.util.Base64;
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
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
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
                "identity.device.introspection-secret=12345678901234567890123456789012",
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
    private final DevicePairingService devicePairingService;
    private final HelperTokenService helperTokenService;
    private final DeviceManagementService deviceManagementService;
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
            DevicePairingService devicePairingService,
            HelperTokenService helperTokenService,
            DeviceManagementService deviceManagementService,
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
        this.devicePairingService = devicePairingService;
        this.helperTokenService = helperTokenService;
        this.deviceManagementService = deviceManagementService;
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
        assertEquals(6, roleMapper.selectPermissionsByRoleCode("PLATFORM_ADMIN").size());
        assertEquals(3, roleMapper.selectPermissionsByRoleCode("TOS_BUSINESS").size());
        assertEquals(2, roleMapper.selectPermissionsByRoleCode("FACTORY_CLOUD").size());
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

    @Test
    @Order(10)
    void trustedDevicePairingStoresOnlyHashesAndRevocationInvalidatesIntrospection() throws Exception {
        IdentityPrincipal principal = userQueryService.loadPrincipal(
                userMapper.selectByUsernameForUpdate("integration-admin").getUserId()
        );
        KeyPair keyPair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        String publicKeySpki = Base64.getEncoder().encodeToString(keyPair.getPublic().getEncoded());
        String proofNonce = Base64.getEncoder().encodeToString(new byte[32]);
        DevicePairingStartResponse pairing = devicePairingService.start(
                new DevicePairingStartRequest(
                        publicKeySpki,
                        proofNonce,
                        sign(keyPair, "tos-device-pairing-start-v1\n" + proofNonce),
                        "Integration helper",
                        "win32",
                        "1.0.0-test",
                        "integration-installation"
                ),
                audit("device-pairing-start")
        );
        devicePairingService.approve(
                principal,
                new DevicePairingAuthorizationRequest(pairing.userCode()),
                audit("device-pairing-approve")
        );
        byte[] tokenNonceBytes = new byte[32];
        tokenNonceBytes[0] = 1;
        String tokenNonce = Base64.getEncoder().encodeToString(tokenNonceBytes);
        String tokenPayload = "tos-device-pairing-token-v1\n" + pairing.deviceCode() + "\n" + tokenNonce;
        DevicePairingTokenResponse token = devicePairingService.pollToken(
                new DevicePairingTokenRequest(
                        pairing.deviceCode(), tokenNonce, sign(keyPair, tokenPayload)
                ),
                audit("device-pairing-token")
        );

        assertEquals("AUTHORIZED", token.status());
        assertTrue(helperTokenService.introspect(
                "12345678901234567890123456789012", token.accessToken()
        ).active());
        String storedTokenHash = jdbcTemplate.queryForObject(
                "SELECT token_hash FROM iam_helper_token WHERE binding_id = ? ORDER BY created_at DESC LIMIT 1",
                String.class,
                token.bindingId()
        );
        String storedDeviceCodeHash = jdbcTemplate.queryForObject(
                "SELECT device_code_hash FROM iam_device_pairing WHERE pairing_id = ?",
                String.class,
                pairing.pairingId()
        );
        String storedUserCodeHash = jdbcTemplate.queryForObject(
                "SELECT user_code_hash FROM iam_device_pairing WHERE pairing_id = ?",
                String.class,
                pairing.pairingId()
        );
        assertNotEquals(token.accessToken(), storedTokenHash);
        assertNotEquals(pairing.deviceCode(), storedDeviceCodeHash);
        assertNotEquals(pairing.userCode().replace("-", ""), storedUserCodeHash);

        String deviceId = jdbcTemplate.queryForObject(
                "SELECT device_id FROM iam_user_device_binding WHERE binding_id = ?",
                String.class,
                token.bindingId()
        );
        DeviceChallengeResponse versionChallenge = helperTokenService.createChallenge(
                new HelperChallengeRequest(token.bindingId(), "1.0.0-beta.4.21"),
                audit("helper-version-challenge")
        );
        helperTokenService.completeChallenge(
                new DeviceChallengeCompleteRequest(
                        versionChallenge.challengeId(),
                        versionChallenge.nonce(),
                        sign(keyPair, versionChallenge.signingPayload())
                ),
                audit("helper-version-complete")
        );
        assertEquals("1.0.0-beta.4.21", jdbcTemplate.queryForObject(
                "SELECT app_version FROM iam_device WHERE device_id = ?",
                String.class,
                deviceId
        ));

        DeviceChallengeResponse legacyChallenge = helperTokenService.createChallenge(
                new HelperChallengeRequest(token.bindingId(), null),
                audit("legacy-helper-challenge")
        );
        assertTrue(legacyChallenge.signingPayload().startsWith("tos-helper-token-v1\n"));
        helperTokenService.completeChallenge(
                new DeviceChallengeCompleteRequest(
                        legacyChallenge.challengeId(),
                        legacyChallenge.nonce(),
                        sign(keyPair, legacyChallenge.signingPayload())
                ),
                audit("legacy-helper-complete")
        );
        assertEquals("1.0.0-beta.4.21", jdbcTemplate.queryForObject(
                "SELECT app_version FROM iam_device WHERE device_id = ?",
                String.class,
                deviceId
        ));

        DeviceChallengeResponse recoveryChallenge = helperTokenService.createRecoveryChallenge(
                new HelperBindingRecoveryChallengeRequest(
                        publicKeySpki,
                        "integration-installation",
                        "1.0.0-beta.4.22"
                ),
                audit("helper-binding-recovery-challenge")
        );
        HelperBindingRecoveryResponse recoveredBinding = helperTokenService.completeRecoveryChallenge(
                new DeviceChallengeCompleteRequest(
                        recoveryChallenge.challengeId(),
                        recoveryChallenge.nonce(),
                        sign(keyPair, recoveryChallenge.signingPayload())
                ),
                audit("helper-binding-recovery-complete")
        );
        assertEquals(token.bindingId(), recoveredBinding.bindingId());
        assertEquals(deviceId, recoveredBinding.deviceId());
        assertEquals(principal.userId(), recoveredBinding.userId());
        assertTrue(helperTokenService.introspect(
                "12345678901234567890123456789012", recoveredBinding.accessToken()
        ).active());
        assertEquals("1.0.0-beta.4.22", jdbcTemplate.queryForObject(
                "SELECT app_version FROM iam_device WHERE device_id = ?",
                String.class,
                deviceId
        ));

        KeyPair secondKeyPair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        byte[] secondProofNonceBytes = new byte[32];
        secondProofNonceBytes[0] = 2;
        String secondProofNonce = Base64.getEncoder().encodeToString(secondProofNonceBytes);
        DevicePairingStartResponse secondPairing = devicePairingService.start(
                new DevicePairingStartRequest(
                        Base64.getEncoder().encodeToString(secondKeyPair.getPublic().getEncoded()),
                        secondProofNonce,
                        sign(secondKeyPair, "tos-device-pairing-start-v1\n" + secondProofNonce),
                        "Second integration helper",
                        "win32",
                        "1.0.0-test",
                        "second-integration-installation"
                ),
                audit("second-device-pairing-start")
        );
        BusinessException bindingConflict = assertThrows(BusinessException.class, () ->
                devicePairingService.approve(
                        principal,
                        new DevicePairingAuthorizationRequest(secondPairing.userCode()),
                        audit("second-device-pairing-approve")
                )
        );
        assertEquals(HttpStatus.CONFLICT, bindingConflict.getStatus());
        assertEquals(ErrorCode.DEVICE_BINDING_LIMIT_REACHED, bindingConflict.getErrorCode());

        deviceManagementService.revokeOwnDevice(
                principal, token.bindingId(), audit("device-binding-revoke")
        );
        assertFalse(helperTokenService.introspect(
                "12345678901234567890123456789012", token.accessToken()
        ).active());
        assertEquals("EXPIRED", devicePairingService.pollToken(
                new DevicePairingTokenRequest(
                        pairing.deviceCode(), tokenNonce, sign(keyPair, tokenPayload)
                ),
                audit("device-pairing-replay")
        ).status());

        byte[] reconnectProofNonceBytes = new byte[32];
        reconnectProofNonceBytes[0] = 3;
        String reconnectProofNonce = Base64.getEncoder().encodeToString(reconnectProofNonceBytes);
        DevicePairingStartResponse reconnectPairing = devicePairingService.start(
                new DevicePairingStartRequest(
                        publicKeySpki,
                        reconnectProofNonce,
                        sign(keyPair, "tos-device-pairing-start-v1\n" + reconnectProofNonce),
                        "Integration helper",
                        "win32",
                        "1.0.0-test",
                        "integration-installation"
                ),
                audit("device-pairing-reconnect-start")
        );
        devicePairingService.approve(
                principal,
                new DevicePairingAuthorizationRequest(reconnectPairing.userCode()),
                audit("device-pairing-reconnect-approve")
        );
        byte[] reconnectTokenNonceBytes = new byte[32];
        reconnectTokenNonceBytes[0] = 4;
        String reconnectTokenNonce = Base64.getEncoder().encodeToString(reconnectTokenNonceBytes);
        DevicePairingTokenResponse reconnectToken = devicePairingService.pollToken(
                new DevicePairingTokenRequest(
                        reconnectPairing.deviceCode(),
                        reconnectTokenNonce,
                        sign(
                                keyPair,
                                "tos-device-pairing-token-v1\n"
                                        + reconnectPairing.deviceCode() + "\n" + reconnectTokenNonce
                        )
                ),
                audit("device-pairing-reconnect-token")
        );
        assertEquals("AUTHORIZED", reconnectToken.status());
        assertEquals(token.bindingId(), reconnectToken.bindingId());
        assertEquals("ACTIVE", jdbcTemplate.queryForObject(
                "SELECT binding_status FROM iam_user_device_binding WHERE binding_id = ?",
                String.class,
                token.bindingId()
        ));
        assertTrue(helperTokenService.introspect(
                "12345678901234567890123456789012", reconnectToken.accessToken()
        ).active());
    }

    @Test
    @Order(11)
    void trustedDeviceMigrationLimitsOneActiveHelperAndAllowsReplacementAfterRevocation() {
        UserResponse user = userCommandService.createUser(
                new UserCreateRequest(
                        "single-helper-user", "single-helper@example.test", "Single Helper User",
                        "00000000-0000-0000-0000-000000000001",
                        Set.of(RoleCode.TOS_BUSINESS.name()), Set.of("jessica"),
                        "SingleHelperStr0ngPass!"
                ),
                actor(), audit("create-single-helper-user")
        );
        String firstDeviceId = "d0000000-0000-4000-8000-000000000001";
        String secondDeviceId = "d0000000-0000-4000-8000-000000000002";
        String firstBindingId = "b0000000-0000-4000-8000-000000000001";
        String secondBindingId = "b0000000-0000-4000-8000-000000000002";

        Integer uniqueIndexCount = jdbcTemplate.queryForObject("""
                SELECT COUNT(*)
                FROM information_schema.statistics
                WHERE table_schema = DATABASE()
                  AND table_name = 'iam_user_device_binding'
                  AND index_name = 'uq_iam_user_device_binding_active_user'
                  AND non_unique = 0
                """, Integer.class);
        assertEquals(1, uniqueIndexCount);
        String generatedColumnExtra = jdbcTemplate.queryForObject("""
                SELECT extra
                FROM information_schema.columns
                WHERE table_schema = DATABASE()
                  AND table_name = 'iam_user_device_binding'
                  AND column_name = 'active_user_id'
                """, String.class);
        assertTrue(generatedColumnExtra != null && generatedColumnExtra.contains("STORED GENERATED"));

        jdbcTemplate.update("""
                INSERT INTO iam_device
                    (device_id, public_key_fingerprint, public_key_spki, key_algorithm, device_label, platform)
                VALUES (?, ?, ?, 'Ed25519', ?, 'win32')
                """, firstDeviceId, "c".repeat(64), "integration-spki-1", "First helper");
        jdbcTemplate.update("""
                INSERT INTO iam_device
                    (device_id, public_key_fingerprint, public_key_spki, key_algorithm, device_label, platform)
                VALUES (?, ?, ?, 'Ed25519', ?, 'win32')
                """, secondDeviceId, "d".repeat(64), "integration-spki-2", "Second helper");
        jdbcTemplate.update("""
                INSERT INTO iam_user_device_binding
                    (binding_id, tenant_id, user_id, device_id, binding_status, bound_at)
                VALUES (?, ?, ?, ?, 'ACTIVE', CURRENT_TIMESTAMP(6))
                """, firstBindingId, user.tenantId(), user.id(), firstDeviceId);

        assertThrows(DuplicateKeyException.class, () -> jdbcTemplate.update("""
                INSERT INTO iam_user_device_binding
                    (binding_id, tenant_id, user_id, device_id, binding_status, bound_at)
                VALUES (?, ?, ?, ?, 'ACTIVE', CURRENT_TIMESTAMP(6))
                """, secondBindingId, user.tenantId(), user.id(), secondDeviceId));

        assertEquals(1, jdbcTemplate.update("""
                UPDATE iam_user_device_binding
                SET binding_status = 'REVOKED', revoked_at = CURRENT_TIMESTAMP(6)
                WHERE binding_id = ? AND binding_status = 'ACTIVE'
                """, firstBindingId));
        assertEquals(1, jdbcTemplate.update("""
                INSERT INTO iam_user_device_binding
                    (binding_id, tenant_id, user_id, device_id, binding_status, bound_at)
                VALUES (?, ?, ?, ?, 'ACTIVE', CURRENT_TIMESTAMP(6))
                """, secondBindingId, user.tenantId(), user.id(), secondDeviceId));
        assertEquals(user.id(), jdbcTemplate.queryForObject(
                "SELECT active_user_id FROM iam_user_device_binding WHERE binding_id = ?",
                String.class,
                secondBindingId
        ));
        var activeBindingPlan = jdbcTemplate.queryForList("""
                EXPLAIN SELECT binding_id
                FROM iam_user_device_binding
                WHERE active_user_id = ?
                FOR UPDATE
                """, user.id());
        assertTrue(activeBindingPlan.stream().anyMatch(row ->
                "uq_iam_user_device_binding_active_user".equals(String.valueOf(row.get("key")))
        ));
        org.junit.jupiter.api.Assertions.assertNull(jdbcTemplate.queryForObject(
                "SELECT active_user_id FROM iam_user_device_binding WHERE binding_id = ?",
                String.class,
                firstBindingId
        ));
    }

    private void restoreEnabled(String userId) {
        UserResponse user = userQueryService.requireUser(userId);
        if (!user.enabled()) {
            userCommandService.changeStatus(
                    userId, new UserStatusRequest(true, user.version()), actor(), audit("restore-admin")
            );
        }
    }

    private String sign(KeyPair keyPair, String payload) throws Exception {
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(keyPair.getPrivate());
        signer.update(payload.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(signer.sign());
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
