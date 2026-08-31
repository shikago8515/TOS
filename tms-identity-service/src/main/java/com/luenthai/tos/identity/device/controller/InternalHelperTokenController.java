package com.luenthai.tos.identity.device.controller;

import com.luenthai.tos.identity.device.dto.HelperTokenIntrospectionRequest;
import com.luenthai.tos.identity.device.dto.HelperTokenIntrospectionResponse;
import com.luenthai.tos.identity.device.service.HelperTokenService;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 仅供受信 TMS 后端调用的 Helper Token introspection。 */
@RestController
@RequestMapping("/api/v1/internal/helper-tokens")
public class InternalHelperTokenController {

    private final HelperTokenService helperTokenService;

    public InternalHelperTokenController(HelperTokenService helperTokenService) {
        this.helperTokenService = helperTokenService;
    }

    /** 使用 Helper introspection 专用共享秘密鉴别调用方，并返回最小设备主体范围。 */
    @PostMapping("/introspect")
    public HelperTokenIntrospectionResponse introspect(
            @RequestHeader(value = "X-TOS-Helper-Introspection-Secret", required = false) String introspectionSecret,
            @Valid @RequestBody HelperTokenIntrospectionRequest request
    ) {
        return helperTokenService.introspect(introspectionSecret, request.token());
    }
}
