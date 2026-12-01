// Where the SonarQube server and its token come from. Pure: environment reads are injected.
// Each environment (`prod` default, `stage`) resolves independently without fallback or cross-mixing:
// options come first (`url`/`token` for prod, `stageUrl`/`stageToken` for stage), then the environment pairs in order.
// A source counts only whole: a url from one source never receives the token of another. No message carries a value.

export const ENVIRONMENTS = ['prod', 'stage'] as const
export type Environment = (typeof ENVIRONMENTS)[number]

export const ENV_NAMES = [
  'SONARQUBE_URL',
  'SONARQUBE_TOKEN',
  'SONAR_URL',
  'SONAR_TOKEN',
  'STAGE_SONARQUBE_URL',
  'STAGE_SONARQUBE_TOKEN',
  'STAGE_SONAR_URL',
  'STAGE_SONAR_TOKEN',
] as const
export type EnvName = (typeof ENV_NAMES)[number]

export type Source = 'options' | 'SONARQUBE_*' | 'SONAR_*' | 'STAGE_SONARQUBE_*' | 'STAGE_SONAR_*'

export type AccessOptions = { url?: unknown; token?: unknown; stageUrl?: unknown; stageToken?: unknown }

type EnvPair = { readonly url: EnvName; readonly token: EnvName; readonly source: Source }

/** The environment pairs, in the order they are tried per environment. */
const ENV_PAIRS: Record<Environment, readonly EnvPair[]> = {
  prod: [
    { url: 'SONARQUBE_URL', token: 'SONARQUBE_TOKEN', source: 'SONARQUBE_*' },
    { url: 'SONAR_URL', token: 'SONAR_TOKEN', source: 'SONAR_*' },
  ],
  stage: [
    { url: 'STAGE_SONARQUBE_URL', token: 'STAGE_SONARQUBE_TOKEN', source: 'STAGE_SONARQUBE_*' },
    { url: 'STAGE_SONAR_URL', token: 'STAGE_SONAR_TOKEN', source: 'STAGE_SONAR_*' },
  ],
}

export type AccessIo = {
  /** The process environment's value of each name the plugin reads. */
  env: () => Promise<Partial<Record<EnvName, string>>>
}

export type Off = 'none' | 'half-option' | 'bad-token' | 'bad-url'

/** What each refusal tells the user: where to set the url and token, never a value. */
export const OFF_TEXT: Record<Off, string> = {
  none:
    "No SonarQube server is configured. Configure SONARQUBE_URL and SONARQUBE_TOKEN in Antigravity's plugin settings (/plugin or Customizations), or export SONARQUBE_URL and SONARQUBE_TOKEN (or SONAR_URL and SONAR_TOKEN) in your environment and reload MCP. For stage, export STAGE_SONARQUBE_URL and STAGE_SONARQUBE_TOKEN (or STAGE_SONAR_URL and STAGE_SONAR_TOKEN).",
  'half-option':
    "Only one of the SonarQube url and token options is set. Set both SONARQUBE_URL and SONARQUBE_TOKEN in Antigravity's plugin settings (/plugin or Customizations), or clear both to use environment variables.",
  'bad-token': 'The SonarQube token is not a valid token (printable ASCII characters, no spaces). Update SONARQUBE_TOKEN and reload MCP.',
  'bad-url':
    'The SonarQube url must be an https address with no user, query or fragment, such as https://sonarqube.example.com (a path such as /sonar is kept). Update SONARQUBE_URL and reload MCP.',
}

/** Refusal messages scoped to the `stage` environment. */
export const STAGE_OFF_TEXT: Record<Off, string> = {
  none: 'No stage SonarQube server is configured. Export STAGE_SONARQUBE_URL and STAGE_SONARQUBE_TOKEN (or STAGE_SONAR_URL and STAGE_SONAR_TOKEN) in your environment and reload MCP.',
  'half-option': 'Only one of the stage SonarQube url and token options is set. Set both stage url and token, or clear both to use the stage environment variables.',
  'bad-token': 'The stage SonarQube token is not a valid token (printable ASCII characters, no spaces). Update the stage token and reload MCP.',
  'bad-url':
    'The stage SonarQube url must be an https address with no user, query or fragment, such as https://sonarqube.example.com (a path such as /sonar is kept). Update the stage url and reload MCP.',
}

export function offText(off: Off, environment: Environment = 'prod'): string {
  return environment === 'stage' ? STAGE_OFF_TEXT[off] : OFF_TEXT[off]
}

/** Printable ASCII with no space, so the `Authorization` header cannot be broken by what was pasted. */
const TOKEN_SHAPE = /^[\x21-\x7e]{1,512}$/

/** Unexpanded Antigravity variable placeholder (for example `${SONARQUBE_URL}` when enabled before filling variables). */
const UNEXPANDED_PLACEHOLDER = /^\$\{[A-Z0-9_]+\}$/

/** Present: a value with something other than whitespace or an unexpanded Antigravity variable placeholder. */
const isSet = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  !(typeof value === 'string' && (!value.trim() || UNEXPANDED_PLACEHOLDER.test(value.trim())))

export function checkToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const token = value.trim()
  return TOKEN_SHAPE.test(token) ? token : undefined
}

/**
 * The server's base (`https://host[:port][/context]`, no trailing slash), or undefined. Only https, so the token never
 * travels in clear text; no credentials, query or fragment; a context path is kept, since SonarQube may run under one.
 */
export function checkUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || text.includes('?') || text.includes('#')) {
    return undefined
  }
  return url.origin + url.pathname.replace(/\/+$/, '')
}

export type Access = { base: string; token: string; source: Source; off?: undefined } | { off: Off }

type Picked = { url: unknown; token: unknown; source: Source; off?: undefined } | { off: 'none' | 'half-option' }

/** The url and token of the first source in `environment` that gives both, or why none does. */
function pick(options: AccessOptions, env: Partial<Record<EnvName, string>>, environment: Environment): Picked {
  const url = environment === 'stage' ? options.stageUrl : options.url
  const token = environment === 'stage' ? options.stageToken : options.token
  if (isSet(url) || isSet(token)) {
    if (!isSet(url) || !isSet(token)) return { off: 'half-option' }
    return { url, token, source: 'options' }
  }
  for (const pair of ENV_PAIRS[environment]) {
    if (isSet(env[pair.url]) && isSet(env[pair.token])) {
      return { url: env[pair.url], token: env[pair.token], source: pair.source }
    }
  }
  return { off: 'none' }
}

/** The base and token to use for `environment`, or why there are none. */
export async function resolveAccess(io: AccessIo, options: AccessOptions, environment: Environment = 'prod'): Promise<Access> {
  const picked = pick(options, await io.env(), environment)
  if (picked.off !== undefined) return { off: picked.off }
  const token = checkToken(picked.token)
  if (token === undefined) return { off: 'bad-token' }
  const base = checkUrl(picked.url)
  if (base === undefined) return { off: 'bad-url' }
  return { base, token, source: picked.source }
}
