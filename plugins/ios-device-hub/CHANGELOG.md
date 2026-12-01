# Changelog

## 0.1.0 - 2026-11-30

- Initial release of `ios-device-hub` (`ios-device-hub` MCP server, `ios-device-hub` skill, and `ios_device_hub` MCP App entrypoints) with zero runtime dependencies on Node.js 22.18+ native TypeScript.
- Implement core `xcrun simctl` lifecycle engine (`list`, `start`, `stop`, `create`, `delete`) and discovery/maintenance actions (`runtimes`, `devicetypes`, `bootstatus`, `erase`, `rename`, `open_gui`, `screenshot`) with per-UDID serialization, compatibility validation, state/duplicate/ambiguity guards, child environment scrubbing, and secret redaction.
- Add stdio JSON-RPC 2.0 MCP server with compile-time `SchemaFor<T>` tool contracts, dynamic `plugin.json` version reporting, `notifications/progress` streaming for `start` (`waitForBoot`) and `bootstatus`, atomic `${PLUGIN_DATA}` preferences store, and `ui://ios-device-hub/app.html` resource serving.
- Build and bundle the continuous-use React + Vite single-file MCP App UI (`ui/dist/app.html`) for `aux_pane` and `global` entrypoints with adaptive visibility-aware polling, search and state/runtime filtering, pinned simulators, inline confirmation guards, native `<dialog>` simulator creator, PNG screenshot preview, read-only non-macOS degradation, and UI logic/bundle serving tests.
