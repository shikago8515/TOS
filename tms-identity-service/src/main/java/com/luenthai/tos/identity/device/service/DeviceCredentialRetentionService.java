package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import java.time.Duration;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 有界清理设备临时凭据；追加式安全审计不在本服务删除范围内。 */
@Service
public class DeviceCredentialRetentionService {

    private static final Duration MINIMUM_RETENTION = Duration.ofDays(1);
    private static final Duration MAXIMUM_RETENTION = Duration.ofDays(365);
    private static final int MAXIMUM_BATCH_SIZE = 5_000;

    private final DeviceMapper deviceMapper;
    private final DeviceIdentityProperties properties;

    public DeviceCredentialRetentionService(DeviceMapper deviceMapper, DeviceIdentityProperties properties) {
        this.deviceMapper = deviceMapper;
        this.properties = properties;
    }

    /**
     * 每 15 分钟每张临时表最多删除一个配置批次，避免长事务和大范围锁；积压由后续轮次消化。
     */
    @Scheduled(initialDelay = 120_000L, fixedDelay = 900_000L)
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public CleanupResult cleanupExpiredCredentials() {
        int batchSize = requireBatchSize();
        Instant now = Instant.now();
        Instant challengeBefore = now.minus(requireRetention(properties.challengeHistoryRetention()));
        Instant tokenBefore = now.minus(requireRetention(properties.helperTokenHistoryRetention()));
        int challenges = deviceMapper.deleteChallengesBefore(challengeBefore, batchSize);
        int pairings = deviceMapper.deletePairingsBefore(challengeBefore, batchSize);
        int tokens = deviceMapper.deleteHelperTokensBefore(tokenBefore, batchSize);
        return new CleanupResult(challenges, pairings, tokens);
    }

    private Duration requireRetention(Duration value) {
        if (value == null || value.compareTo(MINIMUM_RETENTION) < 0 || value.compareTo(MAXIMUM_RETENTION) > 0) {
            throw invalidConfiguration();
        }
        return value;
    }

    private int requireBatchSize() {
        if (properties.cleanupBatchSize() < 1 || properties.cleanupBatchSize() > MAXIMUM_BATCH_SIZE) {
            throw invalidConfiguration();
        }
        return properties.cleanupBatchSize();
    }

    private BusinessException invalidConfiguration() {
        return new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.CONFIGURATION_INVALID, "可信设备保留策略配置无效"
        );
    }

    /** 单轮有界清理统计，只用于测试和内部指标，不作为公开 API。 */
    public record CleanupResult(int challenges, int pairings, int helperTokens) {
    }
}
