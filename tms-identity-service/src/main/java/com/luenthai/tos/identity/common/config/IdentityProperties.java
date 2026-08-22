package com.luenthai.tos.identity.common.config;

import java.time.Duration;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 身份服务全部可部署配置，敏感值仅从运行环境注入。
 *
 * @param session 会话 Cookie 与有效期配置
 * @param login 登录锁定配置
 * @param cors 浏览器精确来源白名单
 * @param bootstrap 空库管理员引导配置
 * @param gateway 网关内部鉴权配置
 * @param navigation 导航目标配置
 */
@ConfigurationProperties(prefix = "identity")
public record IdentityProperties(
        Session session,
        Login login,
        Cors cors,
        Bootstrap bootstrap,
        Gateway gateway,
        Navigation navigation,
        Registration registration,
        Verification verification,
        Mail mail
) {

    /**
     * 会话配置。
     *
     * @param cookieName 浏览器会话 Cookie 名
     * @param secureCookie 是否仅通过 HTTPS 发送
     * @param sameSite Cookie SameSite 策略
     * @param path Cookie 路径
     * @param ttl 普通会话有效期
     * @param rememberTtl 记住登录有效期
     * @param maximumRememberTtl 记住登录的硬上限
     */
    public record Session(
            String cookieName,
            boolean secureCookie,
            String sameSite,
            String path,
            Duration ttl,
            Duration rememberTtl,
            Duration maximumRememberTtl
    ) {
    }

    /**
     * 登录防爆破配置。
     *
     * @param maximumFailures 连续失败锁定阈值
     * @param lockDuration 锁定时长
     * @param rateWindow Redis 登录速率统计窗口
     * @param ipMaximumRequests 单一来源地址在窗口内的最大请求数
     * @param identifierMaximumRequests 单一登录标识在窗口内的最大请求数
     */
    public record Login(
            int maximumFailures,
            Duration lockDuration,
            Duration rateWindow,
            int ipMaximumRequests,
            int identifierMaximumRequests
    ) {
    }

    /**
     * CORS 精确来源配置，不接受通配符。
     *
     * @param allowedOrigins 允许携带凭据的完整 Origin 列表
     */
    public record Cors(List<String> allowedOrigins) {
    }

    /**
     * 首次启动管理员配置。
     *
     * @param username 管理员用户名
     * @param email 管理员邮箱
     * @param password 一次性初始密码
     * @param displayName 管理员显示名
     */
    public record Bootstrap(String username, String email, String password, String displayName) {
    }

    /**
     * Nginx auth_request 内部配置。
     *
     * @param secret 网关与身份服务之间的共享秘密
     */
    public record Gateway(String secret) {
    }

    /**
     * 权限过滤后的导航目标。
     *
     * @param portalUrl TOS 门户地址
     * @param cloudDriveUrl Cloudreve 地址
     * @param allowInsecureLoopback 是否仅在本机开发时允许不同 loopback hostname 使用 HTTP
     * @param allowSameOriginCloudDrive 是否允许受控反向代理把 Cloudreve 放在 TOS 同一 origin 下
     * @param allowInsecureTrustedHttp 是否临时允许受信网络边缘使用明文 HTTP
     */
    public record Navigation(
            String portalUrl,
            String cloudDriveUrl,
            boolean allowInsecureLoopback,
            boolean allowSameOriginCloudDrive,
            boolean allowInsecureTrustedHttp
    ) {
    }

    /**
     * 公开注册开关。
     *
     * @param enabled 是否允许申请待审批账号
     */
    public record Registration(boolean enabled) {
    }

    /**
     * 邮箱验证码的摘要、TTL 与防爆破配置。
     *
     * @param hmacSecret 验证码 HMAC 秘密
     * @param codeLength 数字验证码长度
     * @param ttl 验证码有效期
     * @param sendInterval 同邮箱同用途最小发送间隔
     * @param maximumAttempts 最大校验次数
     * @param ipRateWindow 单一来源地址发送统计窗口
     * @param ipMaximumRequests 单一来源地址在窗口内的最大发送数
     * @param globalRateWindow 全局发送统计窗口
     * @param globalMaximumRequests 全局在窗口内的最大发送数
     */
    public record Verification(
            String hmacSecret,
            int codeLength,
            Duration ttl,
            Duration sendInterval,
            int maximumAttempts,
            Duration ipRateWindow,
            int ipMaximumRequests,
            Duration globalRateWindow,
            int globalMaximumRequests
    ) {
    }

    /**
     * 邮件展示配置，SMTP 连接参数由 Spring Mail 环境变量管理。
     *
     * @param from 已验证发件地址
     * @param subjectPrefix 邮件主题前缀
     */
    public record Mail(String from, String subjectPrefix) {
    }
}
