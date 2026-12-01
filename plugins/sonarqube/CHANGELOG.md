# Changelog

## 0.1.0 - 2026-12-01

- Initial standalone Antigravity release of the SonarQube plugin (`sonarqube_sonarqube` MCP server and `sonarqube` skill).
- Portable `mcp_config.json` using `node`, `${PLUGIN_ROOT}/server/main.ts`, and native Antigravity `variables` (`SONARQUBE_URL` and `SONARQUBE_TOKEN`) alongside OS environment fallback (`SONARQUBE_*` / `SONAR_*`) and isolated optional `stage` environment variables (`STAGE_SONARQUBE_*` / `STAGE_SONAR_*`).
- Expose 8 strictly read-only SonarQube 9.x tools (`sonarqube_quality_gate`, `sonarqube_measures`, `sonarqube_file_measures`, `sonarqube_issues`, `sonarqube_issue`, `sonarqube_rule`, `sonarqube_hotspots`, `sonarqube_branches`) with automatic `sonar-project.properties` detection up to `.git`.
- Read `SERVER_VERSION` dynamically from `plugin.json` in `server/mcp.ts`, use cross-platform `fileURLToPath` root resolution, scrub credential environment variables at startup, strip `Authorization` on cross-origin redirects, and mask raw and base64 tokens in all outputs.
