package com.luenthai.tos.identity.auth.config;

import java.util.concurrent.ThreadPoolExecutor;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.TaskExecutor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

/**
 * 验证码邮件内部异步投递配置，公开接口不等待或传播 SMTP 结果。
 */
@Configuration
public class VerificationDeliveryConfig {

    /**
     * 创建有界邮件投递执行器，队列饱和时由调用方安全销毁未投递验证码。
     *
     * @return 验证码投递执行器
     */
    @Bean("verificationDeliveryExecutor")
    public TaskExecutor verificationDeliveryExecutor() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(1);
        executor.setMaxPoolSize(2);
        executor.setQueueCapacity(100);
        executor.setThreadNamePrefix("verification-mail-");
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(10);
        executor.setRejectedExecutionHandler(new ThreadPoolExecutor.AbortPolicy());
        executor.initialize();
        return executor;
    }
}
