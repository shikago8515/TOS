# Source diagnostics

This bundled LuenThai Desktop plugin polls TOS for failed business-run analysis
jobs and implements a strict two-stage workflow:

1. **Review stage (default):** source is searched and read from allowlisted
   workspaces. The Agent returns source references and a proposed change. No
   write, shell, terminal, process, Git, or deployment tool exists in this
   stage.
2. **Execution stage (explicit approval only):** after the user approves the
   proposal in TOS, the same job is re-leased with
   `executionAuthorization=approved_change`. LuenThai then receives a separate
   mutation toolset that can write only the exact source files listed by the
   preserved read-only review. Existing files require a fresh read/hash before
   each write. The reviewed line-range hash is also revalidated before the
   write-capable Agent starts; any source change after review invalidates the
   approval and requires a new read-only review. Only shell-free allowlisted
   test/build commands are exposed.
   Any additional file requires a new review and a new user approval. File
   deletion, path traversal, Git, pushing, and deployment are unsupported.

The cloud does not enqueue user-stopped runs, expected business omissions,
successful runs, or generic platform incidents. Technical business failures
and unclassified partial runs are analyzed. A reconnecting Desktop leases and
processes one job at a time, so an offline backlog cannot fan out local model,
Excel parsing, or source-read work.

## Connection

Set the Desktop connection `baseUrl` to the TOS public thin proxy, for example:

```text
https://tos.example.com/tos/desktop-api/api/run-observer
```

Do not point a desktop client directly at the private Observer service. The
plugin appends the canonical `/v1/source-agents/...` and
`/v1/source-investigations/...` paths to this prefix. Production URLs must use
HTTPS; HTTP is accepted only for loopback development.

For a TOS workspace, the module list may be empty: Desktop discovers explicit
logical module identifiers from the versioned local
`tms-electron-app/automation-apps/agent-capabilities.json` manifest. Other
source systems must still list identifiers such as `orders` or `shipping.v2`.
Filesystem paths and the `*` wildcard are never valid module identifiers.

Use the server-issued `lsa1` Source Agent credential for production. It binds
one `agentId`, source, environment, scope, repository/module allowlist, and
expiry; do not paste the server-side `RUN_OBSERVER_SOURCE_AGENT_TOKEN` signing
key into Desktop. The connection may narrow its signed allowlist but cannot
expand it. The legacy shared token is accepted only by local/test Observer
environments.

On Windows the credential is protected with current-user DPAPI and is never
returned to the renderer. A DPAPI failure is fatal; production does not
silently fall back to plaintext or another vault.

Hidden, temporary, backup and release-output trees are excluded before the
bounded source-search budget is applied. Active application source is searched
first without exposing generated copies or allowing them to become write
targets.

Source-aware analysis uses the model currently configured in LuenThai. That
model may be local or remote (for example DeepSeek) when
`allowSourceToLocalModel` is enabled. Model location does not alter tool
permissions: the first stage remains read-only, and the execution toolset is
unavailable until the server has recorded the user's explicit approval. When
source-aware model access is disabled, the plugin falls back to deterministic
local correlation.

Leased evidence files are downloaded only through the canonical TOS proxy
route, with the agent/lease headers, size limit and SHA-256 verification. Logs,
CSV/TSV, JSON, XLSX and DOCX evidence are parsed in a temporary directory and
deleted after the investigation. PDF files are neither downloaded, parsed nor
transmitted because they are outside the bug-diagnosis evidence contract. Only
bounded summaries, status and relative source references return to TOS; local
paths, source bodies and evidence bodies do not.

## Local testing

The plugin test suite can run independently from the integration root. An
explicit `HERMES_HOME` is used when supplied; otherwise the installed Desktop
runtime provides the default location lazily.

```powershell
cd integrations/luenthai-source-diagnostics
python -W error::DeprecationWarning -m pytest -o asyncio_default_fixture_loop_scope=function plugins/source_diagnostics/tests -q
```

The real `AIAgent` bridge test is skipped with an explicit reason when the
top-level or target LuenThai Desktop Hermes module is not installed. Internal
import failures still fail the gate. All deterministic store, transport,
security, review and execution tests remain mandatory.
