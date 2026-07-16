from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from cryptography.fernet import Fernet, InvalidToken


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from utils.credential_crypto import decrypt_secret
from utils.mysql_store import ensure_schema, mysql_connection


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Transactionally rotate the encryption key used by active automation credentials.",
    )
    parser.add_argument("--new-key-file", type=Path, required=True)
    parser.add_argument("--backup-file", type=Path)
    parser.add_argument("--create-new-key", action="store_true")
    parser.add_argument("--verify-current", action="store_true")
    parser.add_argument("--verify-with-new-key", action="store_true")
    args = parser.parse_args()

    if args.create_new_key:
        _create_key_file(args.new_key_file)
    new_fernet, fingerprint = _read_fernet(args.new_key_file)

    ensure_schema()
    if args.verify_current:
        count = _verify_current_key()
        print(f"ok=true mode=verify-current credential_count={count}")
        return 0
    if args.verify_with_new_key:
        count = _verify_key(new_fernet)
        print(
            f"ok=true mode=verify-new credential_count={count} "
            f"key_fingerprint={fingerprint}"
        )
        return 0
    if not args.backup_file:
        parser.error("--backup-file is required when rotating credentials")

    count = _rotate(new_fernet, args.backup_file)
    verified_count = _verify_key(new_fernet)
    if verified_count != count:
        raise RuntimeError(
            f"Post-rotation verification count mismatch: updated={count}, verified={verified_count}"
        )
    print(
        f"ok=true mode=rotate credential_count={count} "
        f"key_fingerprint={fingerprint} backup_file={args.backup_file}"
    )
    return 0


def _create_key_file(path: Path) -> None:
    path = path.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    key = Fernet.generate_key().decode("ascii") + "\n"
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(key)


def _read_fernet(path: Path) -> tuple[Fernet, str]:
    raw = path.resolve().read_text(encoding="utf-8").strip().encode("ascii")
    fernet = Fernet(raw)
    fingerprint = hashlib.sha256(raw).hexdigest()[:12]
    return fernet, fingerprint


def _select_active_credentials(cursor: Any, *, for_update: bool = False) -> list[dict[str, Any]]:
    suffix = " FOR UPDATE" if for_update else ""
    cursor.execute(
        """
        SELECT account_id, module_id, account_key, password_ciphertext
        FROM tos_login_accounts
        WHERE is_active = 1
        ORDER BY account_id
        """ + suffix
    )
    return list(cursor.fetchall() or [])


def _verify_current_key() -> int:
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            rows = _select_active_credentials(cursor)
    failures = 0
    for row in rows:
        try:
            decrypt_secret(str(row.get("password_ciphertext") or ""))
        except ValueError:
            failures += 1
    if failures:
        raise RuntimeError(
            f"Current key cannot decrypt {failures} of {len(rows)} active credential records."
        )
    return len(rows)


def _verify_key(fernet: Fernet) -> int:
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            rows = _select_active_credentials(cursor)
    failures = 0
    for row in rows:
        try:
            fernet.decrypt(str(row.get("password_ciphertext") or "").encode("ascii"))
        except (InvalidToken, ValueError, UnicodeEncodeError):
            failures += 1
    if failures:
        raise RuntimeError(
            f"Candidate key cannot decrypt {failures} of {len(rows)} active credential records."
        )
    return len(rows)


def _rotate(new_fernet: Fernet, backup_path: Path) -> int:
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                rows = _select_active_credentials(cursor, for_update=True)
                plaintext_by_id: dict[int, str] = {}
                for row in rows:
                    account_id = int(row["account_id"])
                    plaintext_by_id[account_id] = decrypt_secret(
                        str(row.get("password_ciphertext") or "")
                    )

                _write_backup(backup_path, rows)
                for account_id, plaintext in plaintext_by_id.items():
                    ciphertext = new_fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")
                    cursor.execute(
                        """
                        UPDATE tos_login_accounts
                        SET password_ciphertext = %s, updated_at = CURRENT_TIMESTAMP
                        WHERE account_id = %s AND is_active = 1
                        """,
                        (ciphertext, account_id),
                    )
                    if cursor.rowcount != 1:
                        raise RuntimeError(
                            f"Credential row changed during rotation: account_id={account_id}"
                        )
            connection.commit()
            return len(rows)
        except Exception:
            connection.rollback()
            raise


def _write_backup(path: Path, rows: list[dict[str, Any]]) -> None:
    target = path.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "format": "tos-automation-credential-ciphertext-backup-v1",
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "records": [
            {
                "accountId": int(row["account_id"]),
                "moduleId": str(row.get("module_id") or ""),
                "accountKey": str(row.get("account_key") or ""),
                "passwordCiphertext": str(row.get("password_ciphertext") or ""),
            }
            for row in rows
        ],
    }
    encoded = (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    try:
        descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError as exc:
        raise FileExistsError(f"Backup file already exists: {target}") from exc
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(encoded)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"ok=false error={type(exc).__name__}: {exc}", file=sys.stderr)
        raise SystemExit(1)
