const PRESERVED_EXACT_KEYS = new Set([
  'DEVELOPER_DIR',
  'SDKROOT',
  'HOME',
  'PATH',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'Apple_PubSub_Socket_Render',
])

const PRESERVED_PREFIXES = ['SIMCTL_CHILD_', 'LC_'] as const

const STRIPPED_EXACT_KEYS = new Set([
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GITLAB_TOKEN',
  'GITLAB_PRIVATE_TOKEN',
  'GL_TOKEN',
  'GITLAB_MCP_TOKENS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'RIPGREP_CONFIG_PATH',
  'NODE_AUTH_TOKEN',
  'NPM_TOKEN',
  'NPM_CONFIG_TOKEN',
  'CLAUDECODE',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_SSH_COMMAND',
  'GIT_EXTERNAL_DIFF',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'FASTLANE_SESSION',
  'MATCH_GIT_BASIC_AUTHORIZATION',
  'APPLE_ID_PASSWORD',
  'AC_PASSWORD',
  'ALTOOL_PASSWORD',
  'PGPASSWORD',
  'DATABASE_URL',
  'NODE_OPTIONS',
])

const STRIPPED_PREFIXES = [
  'AWS_',
  'GITLAB_',
  'GITHUB_',
  'NPM_',
  'GIT_CONFIG_',
  'FASTLANE_',
  'MATCH_',
  'ASC_',
  'APP_STORE_CONNECT_',
  'APPLE_API_',
  'DYLD_',
] as const

const STRIPPED_SUFFIXES = [
  '_TOKEN',
  '_SECRET',
  '_KEY',
  '_PASSWORD',
  '_SESSION',
  '_AUTH',
  '_CREDENTIAL',
  '_CREDENTIALS',
] as const

function shouldPreserveEnvKey(key: string): boolean {
  if (PRESERVED_EXACT_KEYS.has(key)) return true
  return PRESERVED_PREFIXES.some((prefix) => key.startsWith(prefix))
}

function shouldStripEnvKey(key: string): boolean {
  if (shouldPreserveEnvKey(key)) return false
  const upper = key.toUpperCase()
  if (STRIPPED_EXACT_KEYS.has(upper)) return true
  if (STRIPPED_PREFIXES.some((prefix) => upper.startsWith(prefix))) return true
  if (STRIPPED_SUFFIXES.some((suffix) => upper.endsWith(suffix))) return true
  return false
}

export function scrubChildEnv(sourceEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const scrubbed: Record<string, string> = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (typeof value !== 'string') continue
    if (shouldStripEnvKey(key)) continue
    scrubbed[key] = value
  }
  return scrubbed
}

export function redactSecrets(text: string): string {
  if (!text) return text
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, 'jwt.***')
    .replace(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, 'sk-ant-***')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, 'sk-***')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})\b/g, 'gh_***')
    .replace(/\bglpat-[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)*/g, 'glpat-***')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, 'xox-***')
    .replace(/\bnpm_[A-Za-z0-9]{16,}\b/g, 'npm_***')
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, 'AKIA***')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1***:***@')
    .replace(/(\bpassword\s*[=:]\s*["']?)[^\s"'&,;]+/gi, '$1***')
    .replace(
      /((?:x-api-key|ANTHROPIC_API_KEY|APPLE_ID_PASSWORD|FASTLANE_PASSWORD|ASC_KEY_ID)\s*[=:]\s*["']?)[^\s"',;]+/gi,
      '$1***',
    )
}
