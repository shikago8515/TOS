package com.luenthai.tos.identity.user.model;

/**
 * 带组织名称和类型的用户查询视图。
 */
public class UserViewRecord extends UserRecord {

    private String tenantName;
    private String tenantType;

    public String getTenantName() {
        return tenantName;
    }

    public void setTenantName(String tenantName) {
        this.tenantName = tenantName;
    }

    public String getTenantType() {
        return tenantType;
    }

    public void setTenantType(String tenantType) {
        this.tenantType = tenantType;
    }
}
