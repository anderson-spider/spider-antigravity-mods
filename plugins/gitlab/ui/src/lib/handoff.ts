import type { MrDetail } from '../types.ts'

export type HandoffActionKind = 'review' | 'fix-ci' | 'threads'
export type HandoffKind = HandoffActionKind | 'attach'

export type HandoffCapabilities = {
  canMessage: boolean
  canUpdateContext: boolean
}

export type HandoffMode = 'direct' | 'hybrid' | 'copy'

export type HandoffButtonDescriptor = {
  kind: HandoffActionKind
  label: string
  ariaLabel: string
  title: string
  variant: 'default' | 'danger'
  icon: 'sparkle' | 'copy' | 'none'
}

export type HandoffToastSpec = {
  title: string
  detail: string
  tone: 'success' | 'default' | 'error'
}

export type HandoffDetailInput = Pick<
  MrDetail,
  'project' | 'iid' | 'host' | 'title' | 'source' | 'target' | 'url' | 'blockers' | 'pipeline' | 'activeWorktree'
>

/** Derive the Agent Handoff execution mode from the host's advertised capabilities. */
export function resolveHandoffMode(caps: HandoffCapabilities): HandoffMode {
  if (caps.canMessage) return 'direct'
  if (caps.canUpdateContext) return 'hybrid'
  return 'copy'
}

/** Format a compact human-readable reference for toast details and context notes. */
export function buildHandoffRef(detail: Pick<HandoffDetailInput, 'project' | 'iid' | 'host'>): string {
  return `${detail.project}!${detail.iid} (${detail.host})`
}

function formatWorktreeNote(detail: Pick<HandoffDetailInput, 'activeWorktree'>): string {
  return detail.activeWorktree
    ? `\nLocal worktree: ${detail.activeWorktree.path} (branch ${detail.activeWorktree.branch})`
    : ''
}

/** Build the structured MR summary attached to chat context via `updateModelContext`. */
export function buildAttachContext(detail: HandoffDetailInput): string {
  const ref = buildHandoffRef(detail)
  const branches = `${detail.source} -> ${detail.target}`
  const wtNote = formatWorktreeNote(detail)
  return `GitLab MR ${ref}\nTitle: ${detail.title}\nBranches: ${branches}${wtNote}\nURL: ${detail.url}\nBlockers: ${detail.blockers.join(', ') || 'none'}`
}

/** Build the agent prompt for a handoff action (`review`, `fix-ci`, or `threads`). */
export function buildHandoffPrompt(
  kind: HandoffActionKind,
  detail: Pick<HandoffDetailInput, 'project' | 'iid' | 'host' | 'source' | 'target' | 'url' | 'pipeline' | 'activeWorktree'>,
): string {
  const branches = `${detail.source} -> ${detail.target}`
  const wtNote = formatWorktreeNote(detail)
  switch (kind) {
    case 'review':
      return `Review GitLab MR !${detail.iid} in ${detail.project} on ${detail.host} (${branches}, ${detail.url})${wtNote} and save any findings as draft notes.`
    case 'fix-ci':
      return `Inspect the failing pipeline #${detail.pipeline?.id ?? ''} jobs and logs for GitLab MR !${detail.iid} in ${detail.project} on ${detail.host} (${branches}, ${detail.url})${wtNote} and help fix the failure.`
    case 'threads':
      return `Inspect all unresolved discussions on GitLab MR !${detail.iid} in ${detail.project} on ${detail.host} (${branches}, ${detail.url})${wtNote} and help address them.`
  }
}

/** Describe the Agent Handoff action buttons to render for the current mode and MR state. */
export function getHandoffButtons(
  mode: HandoffMode,
  state: { pipelineStatus?: string; unresolvedCount: number },
): HandoffButtonDescriptor[] {
  const hasFailedPipeline = state.pipelineStatus?.toLowerCase() === 'failed'
  const { unresolvedCount } = state

  if (mode === 'copy') {
    const buttons: HandoffButtonDescriptor[] = [
      {
        kind: 'review',
        label: 'Copy review',
        ariaLabel: 'Copy review prompt',
        title: 'Copy prompt to review this MR and save findings as draft notes (paste into an agent conversation)',
        variant: 'default',
        icon: 'copy',
      },
    ]
    if (hasFailedPipeline) {
      buttons.push({
        kind: 'fix-ci',
        label: 'Copy fix CI',
        ariaLabel: 'Copy fix pipeline prompt',
        title: 'Copy prompt to inspect failing CI jobs and help fix the pipeline (paste into an agent conversation)',
        variant: 'danger',
        icon: 'copy',
      })
    }
    if (unresolvedCount > 0) {
      const threadWord = unresolvedCount === 1 ? 'thread' : 'threads'
      buttons.push({
        kind: 'threads',
        label: `Copy ${unresolvedCount} ${threadWord}`,
        ariaLabel: `Copy prompt to address ${unresolvedCount} unresolved ${threadWord}`,
        title: 'Copy prompt to inspect and address unresolved review threads (paste into an agent conversation)',
        variant: 'default',
        icon: 'copy',
      })
    }
    return buttons
  }

  const direct = mode === 'direct'
  const buttons: HandoffButtonDescriptor[] = [
    {
      kind: 'review',
      label: 'Review MR',
      ariaLabel: 'Review MR',
      title: direct
        ? 'Start a new agent conversation to review this MR and save findings as draft notes'
        : 'Start a new agent conversation to review this MR if supported, or attach the prompt to chat context and copy it',
      variant: 'default',
      icon: 'sparkle',
    },
  ]
  if (hasFailedPipeline) {
    buttons.push({
      kind: 'fix-ci',
      label: 'Fix pipeline',
      ariaLabel: 'Fix pipeline',
      title: direct
        ? 'Start a new agent conversation to inspect failing CI jobs and help fix the pipeline'
        : 'Start a new agent conversation to inspect failing CI jobs if supported, or attach the prompt to chat context and copy it',
      variant: 'danger',
      icon: 'none',
    })
  }
  if (unresolvedCount > 0) {
    buttons.push({
      kind: 'threads',
      label: `Address ${unresolvedCount}`,
      ariaLabel: `Address ${unresolvedCount} unresolved threads`,
      title: direct
        ? 'Start a new agent conversation to inspect and address unresolved review threads'
        : 'Start a new agent conversation to inspect and address unresolved review threads if supported, or attach the prompt to chat context and copy it',
      variant: 'default',
      icon: 'none',
    })
  }
  return buttons
}

/** Map the result of a handoff invocation to the toast notification shown to the user. */
export function resolveHandoffOutcomeToast(outcome: {
  mode: HandoffMode
  sent: boolean
  attached: boolean
  copied: boolean
  ref: string
}): HandoffToastSpec {
  if (outcome.sent) {
    return { title: 'Started new agent conversation', detail: outcome.ref, tone: 'success' }
  }
  if (outcome.mode === 'copy') {
    if (outcome.copied) {
      return {
        title: 'Copied agent prompt',
        detail: 'Paste into an agent conversation to run.',
        tone: 'success',
      }
    }
    return { title: 'Could not copy agent prompt', detail: outcome.ref, tone: 'error' }
  }
  if (outcome.attached && outcome.copied) {
    return {
      title: 'Attached prompt to chat & copied',
      detail: 'Send in this chat or paste into a new conversation.',
      tone: 'success',
    }
  }
  if (outcome.attached) {
    return {
      title: 'Attached prompt to next message',
      detail: 'Send your next chat message to run it.',
      tone: 'success',
    }
  }
  if (outcome.copied) {
    return {
      title: 'Copied agent prompt',
      detail: 'Paste into an agent conversation to run.',
      tone: 'default',
    }
  }
  return { title: 'Could not start conversation', detail: outcome.ref, tone: 'error' }
}
