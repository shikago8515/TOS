package com.luenthai.tos.identity.device.mapper;

import com.luenthai.tos.identity.device.model.ActiveHelperTokenRecord;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DeviceChallengeRecord;
import com.luenthai.tos.identity.device.model.DevicePairingRecord;
import com.luenthai.tos.identity.device.model.DeviceRecord;
import com.luenthai.tos.identity.device.model.HelperTokenRecord;
import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/** 可信设备、公钥挑战、配对和 Helper Token 的 MySQL 访问接口。 */
@Mapper
public interface DeviceMapper {

    /** 按公钥指纹加锁读取设备；不存在返回 null。 */
    DeviceRecord selectDeviceByFingerprintForUpdate(String fingerprint);

    /** 按设备编号加锁读取设备；不存在返回 null。 */
    DeviceRecord selectDeviceByIdForUpdate(String deviceId);

    /** 新增可信设备。 */
    int insertDeviceIfAbsent(DeviceRecord record);

    /** 刷新仍有效设备的非安全元数据。 */
    int updateActiveDeviceMetadata(DeviceRecord record);

    /** 原子撤销设备，重复撤销返回 0。 */
    int revokeDevice(@Param("deviceId") String deviceId, @Param("actorUserId") String actorUserId,
                     @Param("revokedAt") Instant revokedAt);

    /** 更新设备最近可信使用时间。 */
    int touchDevice(@Param("deviceId") String deviceId, @Param("lastSeenAt") Instant lastSeenAt);

    /** 仅刷新仍有效设备的客户端版本，避免缺失元数据覆盖设备名称、平台或安装标识。 */
    int updateActiveDeviceAppVersion(@Param("deviceId") String deviceId,
                                     @Param("appVersion") String appVersion);

    /** 锁定账号主记录，串行化该账号的绑定创建；账号不存在返回 null。 */
    String lockUserForDeviceBinding(String userId);

    /** 按设备与用户加锁读取唯一绑定。 */
    DeviceBindingRecord selectBindingByDeviceAndUserForUpdate(
            @Param("deviceId") String deviceId, @Param("userId") String userId);

    /** 按用户加锁读取唯一活跃绑定；不存在返回 null，数据库唯一键保证最多一条。 */
    DeviceBindingRecord selectActiveBindingByUserForUpdate(String userId);

    /** 按编号加锁读取绑定联表视图。 */
    DeviceBindingRecord selectBindingByIdForUpdate(String bindingId);

    /** 读取能够签发 Helper Token 的活跃绑定；任一上游状态无效均返回 null。 */
    DeviceBindingRecord selectActiveBindingForHelper(String bindingId);

    /**
     * 按设备公钥与稳定安装编号加锁读取恢复候选；最多返回两条，调用方只接受唯一活跃绑定。
     */
    List<DeviceBindingRecord> selectActiveBindingsForRecovery(
            @Param("fingerprint") String fingerprint,
            @Param("installationId") String installationId,
            @Param("limit") int limit
    );

    /** 新增用户设备绑定。 */
    int insertBinding(DeviceBindingRecord record);

    /** 更新绑定最近可信使用时间。 */
    int touchBinding(@Param("bindingId") String bindingId, @Param("lastUsedAt") Instant lastUsedAt);

    /** 用户重新授权同一设备时，把仍有效绑定迁移到当前可信组织。 */
    int updateActiveBindingTenant(@Param("bindingId") String bindingId, @Param("tenantId") String tenantId);

    /**
     * 用户重新登录并批准同一设备配对后，原子恢复已撤销绑定；非 REVOKED 状态返回 0。
     */
    int reactivateRevokedBinding(@Param("bindingId") String bindingId,
                                 @Param("tenantId") String tenantId,
                                 @Param("boundAt") Instant boundAt);

    /** 当前用户按归属撤销自己的绑定；跨租户或重复撤销返回 0。 */
    int revokeOwnedBinding(@Param("bindingId") String bindingId, @Param("tenantId") String tenantId,
                           @Param("userId") String userId, @Param("revokedAt") Instant revokedAt);

    /** 管理员撤销设备上的全部活跃绑定。 */
    int revokeBindingsByDevice(@Param("deviceId") String deviceId, @Param("actorUserId") String actorUserId,
                               @Param("revokedAt") Instant revokedAt);

    /** 有界返回当前用户自己的设备绑定。 */
    List<DeviceBindingRecord> selectBindingsByUser(@Param("tenantId") String tenantId,
                                                    @Param("userId") String userId,
                                                    @Param("limit") int limit);

    /** 管理员按受控筛选分页读取绑定。 */
    List<DeviceBindingRecord> selectBindingPage(@Param("tenantId") String tenantId,
                                                 @Param("userId") String userId,
                                                 @Param("status") String status,
                                                 @Param("offset") int offset,
                                                 @Param("limit") int limit);

    /** 统计管理员筛选后的绑定总数。 */
    long countBindings(@Param("tenantId") String tenantId, @Param("userId") String userId,
                       @Param("status") String status);

    /** 新增只保存 nonce 摘要的一次性挑战。 */
    int insertChallenge(DeviceChallengeRecord record);

    /** 按挑战编号加锁读取，确保消费只成功一次。 */
    DeviceChallengeRecord selectChallengeForUpdate(String challengeId);

    /** 原子标记挑战已消费。 */
    int consumeChallenge(@Param("challengeId") String challengeId, @Param("consumedAt") Instant consumedAt);

    /** 新增只保存设备码和用户码摘要的 Web 配对。 */
    int insertPairing(DevicePairingRecord record);

    /** 按用户码摘要加锁读取待确认配对。 */
    DevicePairingRecord selectPairingByUserCodeForUpdate(String userCodeHash);

    /** 不加锁预览用户码对应的非敏感配对信息。 */
    DevicePairingRecord selectPairingByUserCode(String userCodeHash);

    /** 按设备码摘要加锁读取轮询配对。 */
    DevicePairingRecord selectPairingByDeviceCodeForUpdate(String deviceCodeHash);

    /** 由登录主体原子批准待确认配对。 */
    int approvePairing(@Param("pairingId") String pairingId, @Param("tenantId") String tenantId,
                       @Param("userId") String userId, @Param("approvedAt") Instant approvedAt);

    /** 由登录主体原子拒绝尚未确认的配对。 */
    int rejectPairing(@Param("pairingId") String pairingId, @Param("rejectedAt") Instant rejectedAt);

    /** 标记配对码已被持有私钥的 helper 消费。 */
    int consumePairing(@Param("pairingId") String pairingId, @Param("consumedAt") Instant consumedAt);

    /** 更新合法签名轮询时间，用于运行审计。 */
    int touchPairingPoll(@Param("pairingId") String pairingId, @Param("lastPolledAt") Instant lastPolledAt);

    /** 新增只保存 SHA-256 摘要的短期 Helper Token。 */
    int insertHelperToken(HelperTokenRecord record);

    /** 联表读取仍有效的 Helper Token，账号、组织、设备或绑定失效均返回 null。 */
    ActiveHelperTokenRecord selectActiveHelperToken(@Param("tokenHash") String tokenHash,
                                                     @Param("now") Instant now);

    /** 更新成功 introspection 的 token 最近使用时间。 */
    int touchHelperToken(@Param("tokenId") String tokenId, @Param("lastSeenAt") Instant lastSeenAt);

    /** 撤销指定绑定的全部 Helper Token。 */
    int revokeHelperTokensByBinding(@Param("bindingId") String bindingId,
                                    @Param("revokedAt") Instant revokedAt);

    /** 撤销指定设备的全部 Helper Token。 */
    int revokeHelperTokensByDevice(@Param("deviceId") String deviceId,
                                   @Param("revokedAt") Instant revokedAt);

    /** 有界删除已过保留期的挑战。 */
    int deleteChallengesBefore(@Param("before") Instant before, @Param("limit") int limit);

    /** 有界删除已过保留期的配对记录。 */
    int deletePairingsBefore(@Param("before") Instant before, @Param("limit") int limit);

    /** 有界删除已过保留期的 Helper Token。 */
    int deleteHelperTokensBefore(@Param("before") Instant before, @Param("limit") int limit);
}
