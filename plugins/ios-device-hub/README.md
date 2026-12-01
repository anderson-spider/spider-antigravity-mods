# iOS Device Hub for Google Antigravity

Manage Apple iOS Simulators on macOS via `xcrun simctl` with safe UDID/name resolution, serialized per-device lifecycle guards (`list`, `start`, `stop`, `create`, `delete`), discovery and maintenance actions, PNG screenshots, and an interactive MCP App hub.

## Features

- **Full Simulator Lifecycle**:
  - `ios_simulator_list`: Filter simulators by state, runtime, platform, availability, or substring query, with optional installed runtimes and device types.
  - `ios_simulator_start`: Boot by UDID or unambiguous name (with optional runtime disambiguation), `waitForBoot` readiness streaming (`notifications/progress`), `Simulator.app` focus (`openGui`), architecture flag (`arch`), and `ignoreIfBooted`.
  - `ios_simulator_stop`: Shut down by UDID, unambiguous name, or `all: true` (avoiding silent `simctl shutdown booted` no-ops), with `ignoreIfShutdown`.
  - `ios_simulator_create`: Create simulators from a device type and optional runtime (auto-selecting the newest compatible available runtime) with compatibility checks and duplicate `(name, runtime)` protection.
  - `ios_simulator_delete`: Delete by UDID, unambiguous name, or `unavailable: true`, refusing `Booted` devices unless `force: true` and automatically unpinning deleted UDIDs from saved preferences.
- **Discovery & Maintenance (`ios_simulator_manage`)**: Enumerate `runtimes` and `devicetypes`, wait on `bootstatus` with live progress, `erase` (`Shutdown` required), `rename`, `open_gui`, and capture headless PNG `screenshot` images (`Booted` required, written safely via unique temp files and never `-`).
- **Interactive Hub Entrypoint (`ios_device_hub`)**: Exposes `aux_pane` and `global` MCP App entrypoints serving the bundled React + Vite single-file UI (`ui/dist/app.html` at `ui://ios-device-hub/app.html`, `text/html;profile=mcp-app`) with adaptive visibility-aware polling, search and state/runtime filters, pinned simulators, Boot/Stop/GUI/Rename/Erase/Delete actions, a native `<dialog>` simulator creator, PNG screenshot preview, and read-only degradation (`hostSupported: false`) on non-macOS hosts.
- **Hardened & Zero-Dependency Runtime**:
  - Runs directly on Node.js `22.18+` native TypeScript type-stripping with zero runtime npm dependencies.
  - Per-UDID async `KeyedMutex` prevents concurrent mutation races across start/stop/delete/erase/rename/screenshot operations.
  - Scrubs credential environment variables (`scrubChildEnv`) before spawning `xcrun` or `open` with `shell: false`, and masks tokens/keys/credentials (`redactSecrets`) in tool errors and logs.
  - Persists pinned UDIDs, default runtime, and last UI filter atomically to `${PLUGIN_DATA}/ios-device-hub-state.json`.

## Prerequisites

- **macOS (`darwin`)** with Xcode and `xcrun simctl` plus at least one installed iOS Simulator runtime (required to execute `simctl` operations; on unsupported hosts, lifecycle tools return `[UNSUPPORTED_PLATFORM]` and `ios_device_hub` reports `hostSupported: false`).
- **Node.js 22.18+**
- **Google Antigravity** (`agy` CLI)

## Installation

Install directly from this repository using the Antigravity CLI:

```bash
agy plugin install https://github.com/anderson-spider/spider-antigravity-mods/tree/ios-device-hub-v0.1.0/plugins/ios-device-hub
```

Re-run the same command to update in place, or run `agy plugin uninstall ios-device-hub` to remove it.

## Tools Reference

| Tool | Visibility | Purpose |
| :--- | :--- | :--- |
| `ios_simulator_list` | Model (`eager`) | List and filter simulators, with optional runtimes, device types, and summary counts. |
| `ios_simulator_start` | Model (`eager`) | Boot a simulator by UDID or unambiguous name, optionally waiting for `bootstatus` and opening `Simulator.app`. |
| `ios_simulator_stop` | Model (`eager`) | Shut down one simulator or all running simulators (`all: true`). |
| `ios_simulator_create` | Model (`eager`) | Create a simulator with compatibility validation and duplicate protection. |
| `ios_simulator_delete` | Model (`eager`) | Delete a simulator (with `force: true` for booted devices) or prune unavailable simulators. |
| `ios_simulator_manage` | Model (`eager`) | Run `runtimes`, `devicetypes`, `bootstatus`, `erase`, `rename`, `open_gui`, or `screenshot` actions. |
| `ios_device_hub` | Model (`eager`) & UI | Open the **iOS Device Hub** panel (`aux_pane` / `global`) and return snapshot + saved preferences. |
| `ios_ui_snapshot` | App-only (`visibility: ["app"]`) | Fetch simulator snapshot, runtimes, device types, counts, preferences, and host support status for the UI. |
| `ios_ui_prefs_update` | App-only (`visibility: ["app"]`) | Persist pinned UDIDs, default runtime, and last filter into `${PLUGIN_DATA}`. |
| `ios_ui_screenshot` | App-only (`visibility: ["app"]`) | Capture a base64 PNG screenshot for a `Booted` simulator by UDID. |

## Safety & Error Handling

Tool execution failures return `isError: true` with a `[ERROR_CODE]` prefix in `content[0].text` and structured JSON in `structuredContent.error` (while malformed protocol requests return standard JSON-RPC errors):

- `INVALID_IDENTIFIER`: Missing or unknown simulator UDID/name.
- `AMBIGUOUS_NAME`: Multiple simulators share the requested name (includes `candidates` with UDID, runtime, and state).
- `INVALID_STATE`: Operation violates simulator state guards (e.g., booting an already `Booted` device without `ignoreIfBooted`, erasing a `Booted` device, or taking a screenshot of a `Shutdown` device).
- `DUPLICATE_SIMULATOR`: Simulator with the same name and runtime already exists (unless `allowDuplicateName: true`).
- `INVALID_DEVICE_TYPE` / `UNAVAILABLE_RUNTIME` / `INCOMPATIBLE_PAIR`: Invalid or incompatible device type/runtime selection.
- `UNSUPPORTED_PLATFORM`: Host is not macOS (`darwin`) or `xcrun simctl` is unavailable.
- `COMMAND_FAILED`: Subprocess failure, timeout, or malformed `simctl` output.

## Development

To develop locally, clone the repository and symlink the plugin into `~/.gemini/config/plugins/`:

```bash
git clone https://github.com/anderson-spider/spider-antigravity-mods.git
ln -s "$(pwd)/spider-antigravity-mods/plugins/ios-device-hub" ~/.gemini/config/plugins/ios-device-hub
```

Install workspace dependencies, build the single-file UI bundle, and run typechecking, tests, and strict manifest validation:

```bash
pnpm install
pnpm --filter ios-device-hub build:ui
pnpm --filter ios-device-hub typecheck
pnpm --filter ios-device-hub test
agy plugin validate --strict plugins/ios-device-hub
```

Set `IOS_DEVICE_HUB_APP_HTML` to a local HTML file path to override the served `ui://ios-device-hub/app.html` bundle during UI development.

## License

[MIT](https://github.com/anderson-spider/spider-antigravity-mods/blob/main/LICENSE).
