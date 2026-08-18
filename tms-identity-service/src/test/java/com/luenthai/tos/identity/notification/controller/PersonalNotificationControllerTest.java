package com.luenthai.tos.identity.notification.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.common.error.GlobalExceptionHandler;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.dto.NotificationPublishResponse;
import com.luenthai.tos.identity.notification.dto.NotificationReadAllResponse;
import com.luenthai.tos.identity.notification.dto.PersonalNotificationFeedResponse;
import com.luenthai.tos.identity.notification.dto.PersonalNotificationResponse;
import com.luenthai.tos.identity.notification.service.PersonalNotificationCommandService;
import com.luenthai.tos.identity.notification.service.PersonalNotificationQueryService;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 个人通知用户端与内部投递端的 HTTP 契约测试。
 */
class PersonalNotificationControllerTest {

    private static final String USER_ID = "11111111-1111-1111-1111-111111111111";
    private static final String TENANT_ID = "22222222-2222-2222-2222-222222222222";
    private static final String NOTIFICATION_ID = "33333333-3333-3333-3333-333333333333";

    private PersonalNotificationQueryService queryService;
    private PersonalNotificationCommandService commandService;
    private IdentityPrincipal principal;
    private UsernamePasswordAuthenticationToken authentication;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        queryService = mock(PersonalNotificationQueryService.class);
        commandService = mock(PersonalNotificationCommandService.class);
        principal = new IdentityPrincipal(
                USER_ID, "business.user", TENANT_ID, "HEADQUARTERS",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), false
        );
        authentication = UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of());
        mockMvc = MockMvcBuilders.standaloneSetup(
                        new PersonalNotificationController(queryService, commandService),
                        new NotificationIngressController(commandService)
                )
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void feedUsesAuthenticatedPrincipalEvenWhenRequestTriesToInjectUserId() throws Exception {
        when(queryService.feed(principal, true, 10, "cursor-0")).thenReturn(new PersonalNotificationFeedResponse(
                List.of(new PersonalNotificationResponse(
                        NOTIFICATION_ID, "TASK", "SUCCESS", "任务完成", "结果已生成", "/home",
                        "AUTOMATION", "run-42", Instant.parse("2026-08-11T01:00:00Z"), null
                )),
                1,
                true,
                "cursor-1"
        ));

        mockMvc.perform(get("/api/v1/notifications?unreadOnly=true&limit=10&cursor=cursor-0&userId=victim")
                        .principal(authentication))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value(NOTIFICATION_ID))
                .andExpect(jsonPath("$.unreadCount").value(1))
                .andExpect(jsonPath("$.hasMore").value(true))
                .andExpect(jsonPath("$.nextCursor").value("cursor-1"));

        verify(queryService).feed(principal, true, 10, "cursor-0");
    }

    @Test
    void readEndpointsRemainCurrentSubjectOnly() throws Exception {
        when(commandService.markAllRead(principal)).thenReturn(new NotificationReadAllResponse(2));

        mockMvc.perform(post("/api/v1/notifications/" + NOTIFICATION_ID + "/read")
                        .principal(authentication))
                .andExpect(status().isNoContent());
        mockMvc.perform(post("/api/v1/notifications/read-all").principal(authentication))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.markedReadCount").value(2));

        verify(commandService).markRead(principal, NOTIFICATION_ID);
        verify(commandService).markAllRead(principal);
    }

    @Test
    void internalIngressUsesDedicatedSecretAndReturnsCreatedStatus() throws Exception {
        when(commandService.publish(eq("service-secret"), any())).thenReturn(
                new NotificationPublishResponse(NOTIFICATION_ID, true)
        );

        mockMvc.perform(post("/api/v1/internal/notifications")
                        .header("X-TOS-Notification-Secret", "service-secret")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "recipientUserId":"11111111-1111-1111-1111-111111111111",
                                  "eventKey":"upload:42",
                                  "sourceType":"factory-upload",
                                  "category":"FILE",
                                  "severity":"SUCCESS",
                                  "title":"文件上传完成",
                                  "message":"工厂文件已经进入共享区。"
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(NOTIFICATION_ID))
                .andExpect(jsonPath("$.created").value(true));

        verify(commandService).publish(eq("service-secret"), any());
    }
}
