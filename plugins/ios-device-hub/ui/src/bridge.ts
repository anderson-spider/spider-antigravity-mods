// Concurrency-capped MCP App bridge: Antigravity allows at most 4 in-flight `tools/call` requests per app.
// Must remain DOM-free and erasableSyntaxOnly-compliant so Node 22.18+ tests can import it directly.
import type { App } from '@modelcontextprotocol/ext-apps'
import type {
  AmbiguousCandidate,
  CreateSimulatorInput,
  CreateSimulatorResult,
  DeleteSimulatorInput,
  DeleteSimulatorResult,
  HubSnapshotOutput,
  ManageSimulatorInput,
  ManageSimulatorResult,
  StartSimulatorInput,
  StartSimulatorResult,
  StopSimulatorInput,
  StopSimulatorResult,
  UiPrefsUpdateInput,
  UiPrefsUpdateOutput,
  UiScreenshotOutput,
} from './types.ts'

export const MAX_IN_FLIGHT = 4
const UNADVERTISED_MESSAGE_TIMEOUT_MS = 5000

export type ToolCallError = {
  code?: string
  message: string
  candidates?: AmbiguousCandidate[]
  details?: Record<string, unknown>
}

export type ToolCallResponse<T = Record<string, unknown>> = {
  ok: boolean
  text: string
  data?: T
  error?: ToolCallError
}

export type SendMessageResult = {
  ok: boolean
  conversationId?: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractCandidates(raw: unknown): AmbiguousCandidate[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: AmbiguousCandidate[] = []
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    if (
      typeof item.udid === 'string' &&
      typeof item.name === 'string' &&
      typeof item.runtime === 'string' &&
      typeof item.state === 'string'
    ) {
      out.push({
        udid: item.udid,
        name: item.name,
        runtime: item.runtime,
        state: item.state,
      })
    }
  }
  return out.length > 0 ? out : undefined
}

export function extractToolCallError(
  name: string,
  text: string,
  structuredContent: unknown,
): ToolCallError {
  if (isPlainObject(structuredContent) && isPlainObject(structuredContent.error)) {
    const raw = structuredContent.error
    const code = typeof raw.code === 'string' && raw.code.trim() ? raw.code.trim() : undefined
    const message =
      typeof raw.message === 'string' && raw.message.trim()
        ? raw.message.trim()
        : text || `Tool ${name} failed.`
    const candidates = extractCandidates(raw.candidates)
    const details = isPlainObject(raw.details) ? raw.details : undefined
    return {
      ...(code ? { code } : {}),
      message,
      ...(candidates ? { candidates } : {}),
      ...(details ? { details } : {}),
    }
  }

  const trimmed = text.trim()
  const prefixMatch = /^\[([A-Z0-9_]+)\]\s*(.+)$/s.exec(trimmed)
  if (prefixMatch?.[1] && prefixMatch[2]) {
    return {
      code: prefixMatch[1],
      message: prefixMatch[2].trim(),
    }
  }

  return {
    message: trimmed || `Tool ${name} failed.`,
  }
}

export function formatToolCallErrorMessage(res: Pick<ToolCallResponse<unknown>, 'text' | 'error'>): string {
  if (res.error) {
    return res.error.code ? `[${res.error.code}] ${res.error.message}` : res.error.message
  }
  return res.text || 'Operation failed.'
}

export class ServerBridge {
  private readonly app: App
  private active = 0
  private readonly queue: (() => void)[] = []
  private messageProbe: 'unknown' | 'supported' | 'rejected' = 'unknown'

  constructor(app: App) {
    this.app = app
  }

  get capabilities() {
    const caps = this.app.getHostCapabilities() as Record<string, unknown> | undefined
    return {
      canMessage: Boolean(caps?.message),
      canUpdateContext: Boolean(caps?.updateModelContext),
      canOpenLinks: Boolean(caps?.openLinks),
    }
  }

  private async acquire(): Promise<void> {
    if (this.active < MAX_IN_FLIGHT && this.queue.length === 0) {
      this.active += 1
      return
    }
    await new Promise<void>((resolve) => this.queue.push(resolve))
  }

  private release(): void {
    const next = this.queue.shift()
    if (next) {
      next()
      return
    }
    this.active = Math.max(0, this.active - 1)
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolCallResponse<T>> {
    await this.acquire()
    try {
      const result = await this.app.callServerTool({ name, arguments: args })
      const text = (result.content ?? [])
        .filter((c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
      if (result.isError) {
        const error = extractToolCallError(name, text, result.structuredContent)
        return {
          ok: false,
          text: text || formatToolCallErrorMessage({ text, error }),
          error,
        }
      }
      return {
        ok: true,
        text,
        data: result.structuredContent as T | undefined,
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        text: message,
        error: { message },
      }
    } finally {
      this.release()
    }
  }

  getSnapshot(args: { query?: string; state?: string; runtime?: string } = {}): Promise<ToolCallResponse<HubSnapshotOutput>> {
    return this.callTool<HubSnapshotOutput>('ios_ui_snapshot', args)
  }

  updatePrefs(args: UiPrefsUpdateInput): Promise<ToolCallResponse<UiPrefsUpdateOutput>> {
    return this.callTool<UiPrefsUpdateOutput>('ios_ui_prefs_update', args as Record<string, unknown>)
  }

  captureScreenshot(udid: string): Promise<ToolCallResponse<UiScreenshotOutput>> {
    return this.callTool<UiScreenshotOutput>('ios_ui_screenshot', { udid })
  }

  startSimulator(args: StartSimulatorInput): Promise<ToolCallResponse<StartSimulatorResult>> {
    return this.callTool<StartSimulatorResult>('ios_simulator_start', args as Record<string, unknown>)
  }

  stopSimulator(args: StopSimulatorInput): Promise<ToolCallResponse<StopSimulatorResult>> {
    return this.callTool<StopSimulatorResult>('ios_simulator_stop', args as Record<string, unknown>)
  }

  createSimulator(args: CreateSimulatorInput): Promise<ToolCallResponse<CreateSimulatorResult>> {
    return this.callTool<CreateSimulatorResult>('ios_simulator_create', args as unknown as Record<string, unknown>)
  }

  deleteSimulator(args: DeleteSimulatorInput): Promise<ToolCallResponse<DeleteSimulatorResult>> {
    return this.callTool<DeleteSimulatorResult>('ios_simulator_delete', args as Record<string, unknown>)
  }

  manageSimulator(args: ManageSimulatorInput): Promise<ToolCallResponse<ManageSimulatorResult>> {
    return this.callTool<ManageSimulatorResult>('ios_simulator_manage', args as unknown as Record<string, unknown>)
  }

  async openLink(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) return
    try {
      await this.app.openLink({ url })
    } catch {
      // Host may decline link opening
    }
  }

  async sendMessage(text: string, opts?: { target?: 'new'; allowUnadvertised?: boolean }): Promise<SendMessageResult> {
    const unadvertised = !this.capabilities.canMessage
    if (unadvertised && (!opts?.allowUnadvertised || this.messageProbe === 'rejected')) {
      return { ok: false }
    }
    try {
      const payload: Record<string, unknown> = {
        role: 'user',
        content: [{ type: 'text', text }],
      }
      if (opts?.target === 'new') {
        payload._meta = { 'com.google.antigravity/message': { target: 'new' } }
      }
      const probing = unadvertised && this.messageProbe !== 'supported'
      const res = probing
        ? await this.app.sendMessage(payload as Parameters<App['sendMessage']>[0], { timeout: UNADVERTISED_MESSAGE_TIMEOUT_MS })
        : await this.app.sendMessage(payload as Parameters<App['sendMessage']>[0])
      if (res?.isError) {
        if (unadvertised) this.messageProbe = 'rejected'
        return { ok: false }
      }
      if (unadvertised) this.messageProbe = 'supported'
      const meta = (res as { _meta?: Record<string, unknown> } | undefined)?._meta?.['com.google.antigravity/message']
      const conversationId =
        meta && typeof meta === 'object' && typeof (meta as Record<string, unknown>).conversationId === 'string'
          ? ((meta as Record<string, unknown>).conversationId as string)
          : undefined
      return { ok: true, ...(conversationId ? { conversationId } : {}) }
    } catch {
      if (unadvertised) this.messageProbe = 'rejected'
      return { ok: false }
    }
  }

  async updateContext(text: string): Promise<boolean> {
    if (!this.capabilities.canUpdateContext) return false
    try {
      await this.app.updateModelContext({ content: text ? [{ type: 'text', text }] : [] })
      return true
    } catch {
      return false
    }
  }
}
