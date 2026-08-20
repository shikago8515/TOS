# -*- coding: utf-8 -*-
"""Shared test environment defaults."""

from __future__ import annotations

import os


os.environ.setdefault("TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE", "true")
os.environ.setdefault("TOS_EXCEL_UPLOAD_BACKUP_ENABLED", "false")
