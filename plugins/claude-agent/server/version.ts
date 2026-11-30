// Single source of truth for the claude-agent plugin version read from plugin.json.
import { readFileSync } from 'node:fs'

function readPluginVersion(): string {
  try {
    const raw = readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')
    const parsed = JSON.parse(raw) as { version?: unknown }
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export const SERVER_VERSION = readPluginVersion()
