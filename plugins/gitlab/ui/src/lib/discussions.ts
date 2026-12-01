import type { DiscussionItem } from '../types.ts'
import { isBotDiscussion } from './handoff.ts'

export type DiscussionFilterState = {
  showResolved: boolean
  showBots: boolean
}

export const DEFAULT_DISCUSSION_FILTER: DiscussionFilterState = {
  showResolved: false,
  showBots: false,
}

export type DiscussionSortOrder = 'newest' | 'oldest'

/** Return the epoch timestamp of the newest note in a discussion (falling back to the root note or 0). */
export function discussionTimestamp(discussion: DiscussionItem): number {
  let latest = 0
  for (const note of discussion.notes) {
    const parsed = Date.parse(note.createdAt)
    if (Number.isFinite(parsed) && parsed > latest) {
      latest = parsed
    }
  }
  return latest
}

/** Filter and sort discussions following T3 Code defaults (hide resolved threads & bot comments unless toggled). */
export function filterAndSortDiscussions(
  discussions: readonly DiscussionItem[],
  filter: DiscussionFilterState,
  order: DiscussionSortOrder,
): {
  visible: DiscussionItem[]
  hiddenCount: number
  resolvedCount: number
  botCount: number
} {
  let resolvedCount = 0
  let botCount = 0
  const filtered: DiscussionItem[] = []

  for (const d of discussions) {
    const isResolved = Boolean(d.resolvable && d.resolved)
    const isBot = isBotDiscussion(d)
    if (isResolved) resolvedCount++
    if (isBot) botCount++
    if (!filter.showResolved && isResolved) continue
    if (!filter.showBots && isBot) continue
    filtered.push(d)
  }

  const visible = filtered.slice().sort((a, b) => {
    const diff = discussionTimestamp(a) - discussionTimestamp(b)
    return order === 'newest' ? -diff : diff
  })

  return {
    visible,
    hiddenCount: discussions.length - visible.length,
    resolvedCount,
    botCount,
  }
}
