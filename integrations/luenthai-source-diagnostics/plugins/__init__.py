"""Test/import root for the staged LuenThai plugin.

Keep this as an extended package so a compatibility test can overlay only
``source_diagnostics`` while the installed Hermes runtime still resolves its
other bundled plugins normally.
"""

from pkgutil import extend_path


__path__ = extend_path(__path__, __name__)
