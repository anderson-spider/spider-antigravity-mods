// The wiring every SonarQube tool shares: resolves server url & token, builds the read-only API client and project
// detector, runs the tool, masks any echoed token, and caps output length. Pure: I/O is injected via `Deps`.
import { ENVIRONMENTS, offText, resolveAccess, type AccessIo, type AccessOptions, type Environment } from './access.ts'
import { SonarError, sonar, type Fetch } from './api.ts'
import { InputError, type Ctx, type Input } from './input.ts'
import { findProjectKey, type ProjectIo } from './project.ts'

export type Deps = {
  access: AccessIo
  project: ProjectIo
  fetch: Fetch
}

export type Options = AccessOptions
export type Reply = { text: string; isError?: true }
export type Tool = (ctx: Ctx, input: Input) => Promise<string>

/** How much of an answer reaches the model. */
export const MAX_CHARS = 60_000

/** Shapes an answer: cuts past MAX_CHARS and sets `isError` only when true. */
export function reply(text: string, isError = false): Reply {
  const cut = text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n[cut at ${MAX_CHARS} characters: page or filter for less]` : text
  return isError ? { text: cut, isError: true } : { text: cut }
}

/** Masks both the raw token and its HTTP Basic base64 encoding (`token:`) in any text echoed back. */
export function maskToken(text: string, token: string): string {
  if (!token) return text
  const basic = btoa(`${token}:`)
  return text.split(basic).join('[token]').split(token).join('[token]')
}

function parseEnvironment(raw: unknown): Environment {
  if (raw === undefined || raw === null) return 'prod'
  if (typeof raw !== 'string' || !raw.trim()) throw new InputError('environment must be a non-empty string.')
  const normalized = raw.trim().toLowerCase()
  if (!(ENVIRONMENTS as readonly string[]).includes(normalized)) {
    throw new InputError(`environment takes ${ENVIRONMENTS.join(', ')}; got ${raw.trim()}.`)
  }
  return normalized as Environment
}

/** Resolves access, runs the tool against SonarQube, and masks any echoed token in every reply. */
export async function run(deps: Deps, tool: Tool, input: Input, options: Options): Promise<Reply> {
  let environment: Environment
  try {
    environment = parseEnvironment(input.environment)
  } catch (error) {
    if (error instanceof InputError) return reply(error.message, true)
    throw error
  }
  const access = await resolveAccess(deps.access, options, environment)
  if (access.off !== undefined) return reply(offText(access.off, environment), true)
  const masked = (text: string, isError = false) => reply(maskToken(text, access.token), isError)
  const ctx: Ctx = {
    sonar: sonar(deps.fetch, access.base, access.token),
    detect: () => findProjectKey(deps.project),
  }
  try {
    return masked(await tool(ctx, input))
  } catch (error) {
    if (error instanceof InputError || error instanceof SonarError) return masked(error.message, true)
    throw error
  }
}
