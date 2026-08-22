package com.luenthai.tos.identity.auth.service;

import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import org.springframework.http.HttpStatus;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;

/**
 * 通用 SMTP 验证码邮件服务，连接与账号信息全部由 Spring Mail 环境变量提供。
 */
@Service
public class VerificationMailService {

    private final JavaMailSender mailSender;
    private final IdentityProperties properties;

    public VerificationMailService(JavaMailSender mailSender, IdentityProperties properties) {
        this.mailSender = mailSender;
        this.properties = properties;
    }

    /**
     * 发送不包含账号是否存在信息的短时验证码邮件。
     */
    public void send(String email, VerificationPurpose purpose, String code) {
        if (properties.mail().from() == null || properties.mail().from().isBlank()) {
            throw unavailable();
        }
        SimpleMailMessage message = new SimpleMailMessage();
        message.setFrom(properties.mail().from());
        message.setTo(email);
        message.setSubject(properties.mail().subjectPrefix() + subject(purpose));
        message.setText("您的验证码是：" + code + "\n验证码将在短时间内失效，请勿转发给任何人。");
        try {
            mailSender.send(message);
        } catch (MailException exception) {
            throw unavailable();
        }
    }

    private String subject(VerificationPurpose purpose) {
        return switch (purpose) {
            case LOGIN -> " 登录验证码";
            case REGISTRATION -> " 注册验证码";
            case PASSWORD_RESET -> " 密码重置验证码";
            case PASSWORD_CHANGE -> " 修改密码验证码";
        };
    }

    private BusinessException unavailable() {
        return new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.VERIFICATION_UNAVAILABLE, "验证码邮件暂时无法发送，请稍后重试"
        );
    }
}
