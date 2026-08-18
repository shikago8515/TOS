package com.luenthai.tos.identity.common.error;

import org.springframework.http.HttpStatus;

/**
 * 可安全返回给调用方的稳定业务异常。
 */
public class BusinessException extends RuntimeException {

    private final HttpStatus status;
    private final String errorCode;

    /**
     * 创建不包含内部异常细节的业务异常。
     *
     * @param status HTTP 状态
     * @param errorCode 稳定错误码
     * @param message 中文用户提示
     */
    public BusinessException(HttpStatus status, String errorCode, String message) {
        super(message);
        this.status = status;
        this.errorCode = errorCode;
    }

    /**
     * 返回 HTTP 状态。
     *
     * @return HTTP 状态
     */
    public HttpStatus getStatus() {
        return status;
    }

    /**
     * 返回稳定错误码。
     *
     * @return 错误码
     */
    public String getErrorCode() {
        return errorCode;
    }
}
