---
name: ios-device-hub
description: Manage Apple iOS Simulators on macOS (list, start/boot, stop/shutdown, create, delete, erase, rename, bootstatus, screenshot, or open Simulator.app) and open the interactive iOS Device Hub panel (`ios_device_hub`). Use when working with iOS Simulators or Xcode Simulator runtimes.
---

# iOS Device Hub

Use the `ios-device-hub` MCP server (`ios-device-hub_ios-device-hub`) to inspect and manage Apple iOS Simulators safely on macOS. Tools may be exposed directly or lazy-loaded via `call_mcp_tool` (`ServerName: "ios-device-hub_ios-device-hub"`).

## Available Tools

- `ios_device_hub`: Open the interactive **iOS Device Hub** MCP App (`aux_pane` or `global`) and return a full snapshot (devices, runtimes, device types, counts, saved preferences, and host support status). Use when the user wants the visual panel or a complete hub overview.
- `ios_simulator_list`: List simulators with optional filters (`state`, `runtime`, `platform`, `availableOnly`, `query`) and optional `includeRuntimes` / `includeDeviceTypes`.
- `ios_simulator_start`: Boot a simulator by `udid` or unambiguous `name` (optionally disambiguated by `runtime`). Set `waitForBoot: true` to wait for boot readiness with progress updates, `openGui: true` to open `Simulator.app`, and `ignoreIfBooted: true` when idempotency is desired.
- `ios_simulator_stop`: Shut down a running simulator by `udid` or unambiguous `name`, or shut down all running simulators with `all: true` (optionally scoped by `runtime`). Set `ignoreIfShutdown: true` for idempotent stops.
- `ios_simulator_create`: Create a new simulator with `name`, `deviceType` (name or identifier), and optional `runtime` (defaults to the newest compatible available runtime). Set `allowDuplicateName: true` only when duplicate names on the same runtime are intentional.
- `ios_simulator_delete`: Delete a simulator by `udid` or unambiguous `name`, or prune unavailable simulators with `unavailable: true`. Deleting a `Booted` or `Booting` simulator requires `force: true` (which shuts it down first).
- `ios_simulator_manage`: Run discovery and maintenance actions via `action`:
  - `runtimes` (optional `availableOnly: true`)
  - `devicetypes`
  - `bootstatus` (waits for boot readiness on a `Booted` or `Booting` simulator and streams progress)
  - `erase` (`Shutdown` simulator required)
  - `rename` (requires non-empty `newName`)
  - `open_gui` (opens `Simulator.app`, optionally focused on a target simulator)
  - `screenshot` (`Booted` simulator required; returns PNG base64 image content)

## Workflow Rules

1. **Discover before mutating**: Call `ios_simulator_list` first when the target UDID or runtime is unknown.
2. **Disambiguate names safely**: If a name matches multiple simulators (`AMBIGUOUS_NAME`), inspect the returned `candidates` and retry with `udid` or `name` + `runtime`.
3. **Respect lifecycle guards**: Do not bypass state, duplicate, or compatibility guards (`INVALID_STATE`, `DUPLICATE_SIMULATOR`, `INCOMPATIBLE_PAIR`, `UNAVAILABLE_RUNTIME`, `UNSUPPORTED_PLATFORM`) with raw `xcrun simctl` shell commands unless explicitly falling back outside MCP scope. Report structured errors and candidate details clearly to the user.
4. **Confirm destructive operations**: Ask the user for explicit confirmation before deleting simulators (`ios_simulator_delete`) or erasing simulator contents (`ios_simulator_manage` with `action: "erase"`) unless they already requested that destructive action unambiguously.
5. **Verify macOS host support**: On non-macOS hosts or when Xcode/`xcrun simctl` is unavailable, lifecycle tools return `[UNSUPPORTED_PLATFORM]` and `ios_device_hub` reports `hostSupported: false`.
