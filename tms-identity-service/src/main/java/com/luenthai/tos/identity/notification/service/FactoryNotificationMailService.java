package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.notification.model.NotificationEmailOutboxRecord;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Service;

/** 仅负责将已声明的工厂文件邮件投递到 SMTP。 */
@Service
public class FactoryNotificationMailService {

    private final JavaMailSender mailSender;
    private final IdentityProperties properties;

    public FactoryNotificationMailService(JavaMailSender mailSender, IdentityProperties properties) {
        this.mailSender = mailSender;
        this.properties = properties;
    }

    public void send(NotificationEmailOutboxRecord record) {
        SimpleMailMessage message = new SimpleMailMessage();
        String from = properties.mail() == null ? null : properties.mail().from();
        if (from != null && !from.isBlank()) {
            message.setFrom(from.trim());
        }
        message.setTo(record.getRecipientEmail());
        message.setSubject(record.getSubject());
        message.setText(record.getMessage());
        mailSender.send(message);
    }
}
