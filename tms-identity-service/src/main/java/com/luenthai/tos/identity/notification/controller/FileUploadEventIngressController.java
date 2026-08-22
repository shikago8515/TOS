package com.luenthai.tos.identity.notification.controller;

import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.notification.dto.FileUploadedEventRequest;
import com.luenthai.tos.identity.notification.dto.FileUploadedEventResponse;
import com.luenthai.tos.identity.notification.service.FileUploadEventService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 接收共享云盘可靠任务提交的文件上传事实。 */
@RestController
@RequestMapping("/api/v1/internal/events")
public class FileUploadEventIngressController {

    private final FileUploadEventService eventService;
    private final AuditContextFactory auditContextFactory;

    public FileUploadEventIngressController(
            FileUploadEventService eventService,
            AuditContextFactory auditContextFactory
    ) {
        this.eventService = eventService;
        this.auditContextFactory = auditContextFactory;
    }

    @PostMapping("/file-uploaded")
    public ResponseEntity<FileUploadedEventResponse> accept(
            @RequestHeader(value = "X-TOS-Notification-Secret", required = false) String serviceSecret,
            @Valid @RequestBody FileUploadedEventRequest request,
            HttpServletRequest servletRequest
    ) {
        FileUploadedEventResponse response = eventService.accept(
                serviceSecret, request, auditContextFactory.from(servletRequest)
        );
        return ResponseEntity.status(response.duplicate() ? HttpStatus.OK : HttpStatus.CREATED).body(response);
    }
}
