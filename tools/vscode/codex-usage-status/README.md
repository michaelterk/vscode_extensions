# Codex Usage Status

Standalone VS Code status-bar extension for ChatGPT Codex rate-limit windows.
Reads local App Server account metadata; never submits prompts/starts model turns.

Default remaining-capacity display:
```text
Codex 5h 76% · 1w 39%
```

Hover: used percentages, resets, available plan type/additional metered buckets.
Click: native detail list. Whole numbers stay compact (`99%`), fractions use
up to two decimal places (`99.54%`).

## Requirements

VS Code ≥1.96, ChatGPT-backed sign-in, and either `codex` on `PATH` or the
official OpenAI Codex extension's safely located bundled CLI. Never read that
extension's credentials/private state. API-key-only/Bedrock auth exposes no ChatGPT usage.

## Commands

- `Codex: Refresh Usage Status`
- `Codex: Show Usage Details`
- `Codex: Restart Usage Status`

Settings: executable path, 30–3,600-second fallback polling, remaining/used,
status-bar side, warning thresholds. Notifications update between polls.

## Development

Required for extension changes:
```bash
npm run check
```

Unit coverage: ≥90% lines across all source modules. App Server behavior changes
also require a signed-in integration probe; specify the executable if absent from `PATH`:
```bash
CODEX_STATUS_CODEX_PATH=/absolute/path/to/codex npm run test:integration
```

From the repository root, build and install this extension with:

```sh
npm ci
npm run package -- codex-usage-status
node scripts/install.mjs codex-usage-status
```

See the [repository installation guide](https://github.com/michaelterk/vscode_extensions#install) for profiles
and local/remote placement. Packages are stored in root `vsix/`.

Reload VS Code. `Codex Usage Status` output shows connection errors/resolved CLI,
never prompt content.

## Architecture

| Module | Owner |
| --- | --- |
| `src/app-server-client.js` | stdio JSON-RPC lifecycle |
| `src/codex-path.js` | executable discovery |
| `src/rate-limits.js` | interpretation/formatting |
| `src/status-bar.js` | presentation |
| `src/controller.js` | refresh/notifications/recovery |
| `src/extension.js` | activation/command wiring only |

Use official [App Server protocol](https://learn.chatgpt.com/docs/app-server)
`account/rateLimits/read`/`account/rateLimits/updated`.

## Contributor rules

Keep this standalone extension independent of the portfolio app.

### Boundaries

- Preserve the module ownership above; `extension.js` only activates, registers
  commands, and wires dependencies.
- Use status bar, tooltips, native notifications when sufficient; no webviews/HTML.
- Use supported account endpoints; never read credential files, scrape UI or
  `/status`, log prompts, or invoke models.
- Prefer Node/VS Code built-ins; dependencies require demonstrated need.
- Keep files focused, normally <250 lines; split by ownership, not line count.

### Generated paths

Exclude `node_modules/`, `dist/`, `coverage/`, `.vscode-test/`, `*.vsix`
from reads/searches/edits/audits unless explicitly targeting packaging/generated output.
[Development](#development) owns verification.
