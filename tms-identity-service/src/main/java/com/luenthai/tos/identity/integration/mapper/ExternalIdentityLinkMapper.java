package com.luenthai.tos.identity.integration.mapper;

import com.luenthai.tos.identity.integration.model.ExternalIdentityLinkRecord;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/** 外部身份映射的 MySQL 访问边界。 */
@Mapper
public interface ExternalIdentityLinkMapper {

    ExternalIdentityLinkRecord selectByProviderAndSubject(
            @Param("providerCode") String providerCode,
            @Param("externalSubject") String externalSubject
    );

    ExternalIdentityLinkRecord selectByProviderAndUser(
            @Param("providerCode") String providerCode,
            @Param("userId") String userId
    );

    int insert(ExternalIdentityLinkRecord record);

    int updateSubjectForUser(
            @Param("providerCode") String providerCode,
            @Param("userId") String userId,
            @Param("externalSubject") String externalSubject
    );
}
