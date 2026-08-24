import unittest

from utils.mysql_store import (
    _activity_data_scope_condition,
    _owned_data_scope_condition,
    _tenant_data_scope_condition,
)
from utils.request_identity import DataScope
from utils.ticket_owner_schedule_store import _schedule_scope_condition


TENANT_ID = "11111111-1111-1111-1111-111111111111"
USER_ID = "22222222-2222-2222-2222-222222222222"


def _scope(*, administrator: bool) -> DataScope:
    permissions = ("tos.portal.use", "iam.user.manage") if administrator else ("tos.portal.use",)
    return DataScope(
        tenant_id=TENANT_ID,
        user_id=USER_ID,
        username="admin" if administrator else "member",
        permissions=permissions,
        visibility="owner",
    )


class LegacyUnscopedAdminVisibilityTests(unittest.TestCase):
    def test_platform_admin_reads_owned_and_legacy_unscoped_rows(self) -> None:
        admin = _scope(administrator=True)

        activity_sql, activity_params = _activity_data_scope_condition(admin, "ar")
        tenant_sql, tenant_params = _tenant_data_scope_condition(admin, "la")
        owned_sql, owned_params = _owned_data_scope_condition(admin, "b", "owner_user_id")
        schedule_sql, schedule_params = _schedule_scope_condition(admin, "s")

        self.assertIn("ar.tenant_id IS NULL AND ar.actor_user_id IS NULL", activity_sql)
        self.assertIn("la.tenant_id IS NULL", tenant_sql)
        self.assertIn("b.tenant_id IS NULL AND b.owner_user_id IS NULL", owned_sql)
        self.assertIn("s.tenant_id IS NULL AND s.owner_user_id IS NULL", schedule_sql)
        self.assertEqual(activity_params, [TENANT_ID, USER_ID])
        self.assertEqual(tenant_params, [TENANT_ID])
        self.assertEqual(owned_params, [TENANT_ID, USER_ID])
        self.assertEqual(schedule_params, [TENANT_ID, USER_ID])

    def test_regular_user_remains_strictly_owner_scoped(self) -> None:
        member = _scope(administrator=False)

        activity_sql, _ = _activity_data_scope_condition(member, "ar")
        tenant_sql, _ = _tenant_data_scope_condition(member, "la")
        owned_sql, _ = _owned_data_scope_condition(member, "b", "owner_user_id")
        schedule_sql, _ = _schedule_scope_condition(member, "s")

        for sql in (activity_sql, tenant_sql, owned_sql, schedule_sql):
            self.assertNotIn("IS NULL", sql)


if __name__ == "__main__":
    unittest.main()
