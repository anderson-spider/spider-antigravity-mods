import { useEffect, useMemo, useRef, useState } from 'react'
import { submitDraft, type RunAction } from '../lib/actions.ts'
import {
  DEFAULT_DISCUSSION_FILTER,
  filterAndSortDiscussions,
  type DiscussionFilterState,
  type DiscussionSortOrder,
} from '../lib/discussions.ts'
import { canFixDiscussion, formatDiscussionLocation, isBotDiscussion, type HandoffMode } from '../lib/handoff.ts'
import { formatRelativeTime } from '../lib/query.ts'
import type { DiscussionItem, MrDetail } from '../types.ts'
import { Avatar, ChatPlusIcon, CheckIcon, ChevronIcon, CopyIcon, FilterIcon, HammerIcon, PenIcon, SortIcon } from './Icons.tsx'
import { MarkdownView } from './MarkdownView.tsx'

export function DiscussionsTab({
  detail,
  busy,
  handoffBusy,
  fixingKey,
  copiedItemKey,
  handoffMode,
  canUpdateContext,
  attachedIds,
  onOpenLink,
  onJumpToFile,
  onRunAction,
  onFixDiscussion,
  onAddDiscussionToChat,
}: {
  detail: MrDetail
  busy: boolean
  handoffBusy: boolean
  fixingKey: string | null
  copiedItemKey: string | null
  handoffMode: HandoffMode
  canUpdateContext: boolean
  attachedIds: ReadonlySet<string>
  onOpenLink: (url: string) => void
  onJumpToFile: (path: string) => void
  onRunAction: RunAction
  onFixDiscussion: (discussion: DiscussionItem) => Promise<void>
  onAddDiscussionToChat: (discussion: DiscussionItem) => Promise<void>
}) {
  const [filter, setFilter] = useState<DiscussionFilterState>(DEFAULT_DISCUSSION_FILTER)
  const [sortOrder, setSortOrder] = useState<DiscussionSortOrder>('newest')
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const filterWrapRef = useRef<HTMLDivElement | null>(null)
  const [expandedResolvedIds, setExpandedResolvedIds] = useState<Set<string>>(() => new Set())
  const [replyingId, setReplyingId] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [editingNote, setEditingNote] = useState<{ kind: 'note' | 'draft'; id: number; body: string } | null>(null)
  const [newComment, setNewComment] = useState('')

  useEffect(() => {
    if (!filterMenuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target as Node)) {
        setFilterMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [filterMenuOpen])

  const { visible, hiddenCount, resolvedCount, botCount } = useMemo(
    () => filterAndSortDiscussions(detail.discussions, filter, sortOrder),
    [detail.discussions, filter, sortOrder],
  )

  const mrKey = `${detail.host}:${detail.project}:${detail.iid}`
  const canEditAuthor = (author: string) =>
    Boolean(detail.currentUser && author.toLowerCase() === detail.currentUser.toLowerCase())

  const submitReply = async (discussionId: string, draft: boolean) => {
    const body = replyText.trim()
    if (!body) return
    await submitDraft(
      () => onRunAction('reply', { discussionId, body, draft }),
      () => {
        setReplyText('')
        setReplyingId(null)
      },
    )
  }

  const submitEdit = async () => {
    if (!editingNote) return
    const body = editingNote.body.trim()
    if (!body) return
    await submitDraft(
      () =>
        onRunAction('edit_note', {
          noteId: editingNote.id,
          body,
          draft: editingNote.kind === 'draft',
        }),
      () => setEditingNote(null),
    )
  }

  const submitComment = async (draft: boolean) => {
    const body = newComment.trim()
    if (!body) return
    await submitDraft(
      () => onRunAction('comment', { body, draft }),
      () => setNewComment(''),
    )
  }

  const toggleExpandedResolved = (id: string) => {
    setExpandedResolvedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderDiscussionActionButtons = (th: DiscussionItem, compact: boolean) => {
    const chatId = `discussion:${mrKey}:${th.id}`
    const fixKey = `fix:discussion:${th.id}`
    const isAttached = canUpdateContext && attachedIds.has(chatId)
    const isFixing = fixingKey === fixKey
    const isCopiedFix = copiedItemKey === fixKey
    const isCopiedChat = copiedItemKey === chatId
    const showFix = !compact && canFixDiscussion(th)

    return (
      <div className="row" style={{ gap: 4, flexShrink: 0 }}>
        {showFix ? (
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            disabled={handoffBusy}
            title={
              handoffMode === 'copy'
                ? 'Copy prompt to address this review comment'
                : 'Send this review comment to the current agent conversation to fix'
            }
            onClick={() => void onFixDiscussion(th)}
          >
            {isCopiedFix ? <CheckIcon size={11} /> : handoffMode === 'copy' ? <CopyIcon /> : <HammerIcon size={11} />}
            <span>{isFixing ? 'Preparing…' : handoffMode === 'copy' ? 'Copy fix' : 'Fix'}</span>
          </button>
        ) : null}

        {th.resolvable ? (
          <button
            type="button"
            className="btn btn-xs"
            disabled={busy}
            onClick={() => void onRunAction(th.resolved ? 'unresolve' : 'resolve', { discussionId: th.id })}
          >
            {th.resolved ? 'Unresolve' : 'Resolve'}
          </button>
        ) : null}

        <button
          type="button"
          className={`btn btn-xs ${isAttached ? 'btn-active' : 'btn-ghost'}`}
          disabled={handoffBusy}
          title={
            canUpdateContext
              ? isAttached
                ? 'Remove this discussion from pending chat context'
                : 'Add this discussion to your next chat message'
              : 'Copy this discussion formatted for an agent conversation'
          }
          onClick={() => void onAddDiscussionToChat(th)}
        >
          {isAttached || isCopiedChat ? (
            <CheckIcon size={11} />
          ) : canUpdateContext ? (
            <ChatPlusIcon size={11} />
          ) : (
            <CopyIcon />
          )}
          <span>{canUpdateContext ? (isAttached ? 'Added' : 'Add to chat') : 'Copy context'}</span>
        </button>
      </div>
    )
  }

  return (
    <div className="detail-scroll scroller">
      <div className="stack" style={{ maxWidth: 920 }}>
        {/* Pending private draft notes */}
        {detail.drafts.length > 0 ? (
          <section
            className="card"
            style={{
              borderColor: 'color-mix(in srgb, var(--fg-info) 45%, transparent)',
              background: 'color-mix(in srgb, var(--fg-info) 6%, var(--bg-secondary))',
            }}
          >
            <div className="card-header" style={{ background: 'color-mix(in srgb, var(--fg-info) 10%, var(--bg-secondary))' }}>
              <div className="row" style={{ gap: 7 }}>
                <span className="pill pill-info">Draft review</span>
                <strong>
                  {detail.drafts.length} private draft note{detail.drafts.length === 1 ? '' : 's'}
                </strong>
              </div>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void onRunAction('publish_all_drafts')}>
                Publish all drafts
              </button>
            </div>
            <div>
              {detail.drafts.map((dr, idx) => {
                const isEditing = editingNote?.kind === 'draft' && editingNote.id === dr.id
                return (
                  <div
                    key={dr.id}
                    className="row-between card-pad"
                    style={{
                      background: 'var(--bg-primary)',
                      borderTop: idx > 0 ? '1px solid var(--bd-subtle)' : undefined,
                      alignItems: 'flex-start',
                    }}
                  >
                    <div className="stack" style={{ gap: 6, minWidth: 0, flex: 1 }}>
                      {dr.at?.path ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs mono"
                          style={{ padding: 0, justifyContent: 'flex-start', color: 'var(--fg-info)' }}
                          onClick={() => onJumpToFile(dr.at!.path)}
                        >
                          {dr.at.path}
                          {dr.at.line ? `:${dr.at.line}` : dr.at.oldLine ? `:L${dr.at.oldLine}` : ''}
                        </button>
                      ) : null}
                      {isEditing ? (
                        <div className="stack" style={{ gap: 6 }}>
                          <textarea
                            className="textarea"
                            rows={2}
                            autoFocus
                            value={editingNote.body}
                            onChange={(e) => setEditingNote({ kind: 'draft', id: dr.id, body: e.target.value })}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && editingNote.body.trim() && !busy) {
                                e.preventDefault()
                                void submitEdit()
                              } else if (e.key === 'Escape') {
                                setEditingNote(null)
                              }
                            }}
                          />
                          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                            <button type="button" className="btn btn-xs" onClick={() => setEditingNote(null)}>
                              Cancel
                            </button>
                            <button type="button" className="btn btn-xs btn-primary" disabled={busy || !editingNote.body.trim()} onClick={() => void submitEdit()}>
                              Save draft
                            </button>
                          </div>
                        </div>
                      ) : (
                        <MarkdownView source={dr.body} onOpenLink={onOpenLink} />
                      )}
                    </div>
                    {!isEditing ? (
                      <div className="row-nowrap" style={{ gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          disabled={busy}
                          title="Edit draft note"
                          onClick={() => setEditingNote({ kind: 'draft', id: dr.id, body: dr.body })}
                        >
                          <PenIcon />
                          <span>Edit</span>
                        </button>
                        <button type="button" className="btn btn-xs" disabled={busy} onClick={() => void onRunAction('publish_draft', { noteId: dr.id })}>
                          Publish
                        </button>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </section>
        ) : null}

        {/* T3 Code-style Filter & Sort Header */}
        <div className="row-between">
          <div className="row" style={{ gap: 8 }}>
            <h3 className="section-heading">Comments ({detail.discussions.length})</h3>
          </div>

          <div className="row-nowrap" style={{ gap: 6 }}>
            <div ref={filterWrapRef} className="popover-wrap">
              <button
                type="button"
                className={`btn btn-xs ${filterMenuOpen || hiddenCount > 0 ? 'btn-active' : 'btn-ghost'}`}
                onClick={() => setFilterMenuOpen((o) => !o)}
                aria-label="Filter comments"
              >
                <FilterIcon />
                <span>{hiddenCount > 0 ? `${hiddenCount} hidden` : 'Filter'}</span>
              </button>

              {filterMenuOpen ? (
                <div className="popover-menu" style={{ width: 210 }}>
                  <div className="card-header" style={{ padding: '6px 10px', fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}>
                    Show
                  </div>
                  <label className="menu-check-item">
                    <span>Bot comments ({botCount})</span>
                    <input
                      type="checkbox"
                      checked={filter.showBots}
                      onChange={(e) => setFilter((prev) => ({ ...prev, showBots: e.target.checked }))}
                    />
                  </label>
                  <label className="menu-check-item">
                    <span>Resolved ({resolvedCount})</span>
                    <input
                      type="checkbox"
                      checked={filter.showResolved}
                      onChange={(e) => setFilter((prev) => ({ ...prev, showResolved: e.target.checked }))}
                    />
                  </label>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
              title={sortOrder === 'newest' ? 'Showing newest first (click for oldest first)' : 'Showing oldest first (click for newest first)'}
            >
              <SortIcon />
              <span>{sortOrder === 'newest' ? 'Newest first' : 'Oldest first'}</span>
            </button>
          </div>
        </div>

        {/* Threads */}
        {detail.discussions.length === 0 ? (
          <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--fg-secondary)', padding: 28 }}>
            No discussions on this merge request yet.
          </div>
        ) : visible.length === 0 ? (
          <div className="card card-pad stack" style={{ alignItems: 'center', color: 'var(--fg-secondary)', padding: 24, gap: 8 }}>
            <span>
              All {hiddenCount} discussion{hiddenCount === 1 ? '' : 's'} hidden by current filters.
            </span>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => setFilter({ showResolved: true, showBots: true })}
            >
              Show all ({detail.discussions.length})
            </button>
          </div>
        ) : (
          visible.map((th) => {
            const isResolvedThread = Boolean(th.resolvable && th.resolved)
            const isCollapsed = isResolvedThread && !expandedResolvedIds.has(th.id)
            const rootNote = th.notes[0]
            const loc = formatDiscussionLocation(th.at)

            if (isCollapsed && rootNote) {
              return (
                <article key={th.id} className="card">
                  <div className="card-header" style={{ background: 'var(--bg-primary)' }}>
                    <button
                      type="button"
                      className="thread-collapsed-header"
                      onClick={() => toggleExpandedResolved(th.id)}
                      aria-expanded={false}
                      title="Expand resolved discussion"
                    >
                      <ChevronIcon collapsed size={12} />
                      <Avatar username={rootNote.author} size={16} />
                      <strong style={{ color: 'var(--fg-primary)', flexShrink: 0 }}>{rootNote.author}</strong>
                      {loc ? (
                        <span className="mono truncate" style={{ maxWidth: 220, color: 'var(--fg-info)', fontSize: 'var(--text-xs)' }}>
                          {loc}
                        </span>
                      ) : null}
                      <span className="pill pill-success">Resolved</span>
                      {th.notes.length > 1 ? (
                        <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--fg-tertiary)', flexShrink: 0 }}>
                          {th.notes.length} notes
                        </span>
                      ) : null}
                      <span className="truncate" style={{ color: 'var(--fg-tertiary)', fontSize: 'var(--text-xs)' }}>
                        {rootNote.body.replace(/\s+/g, ' ').trim()}
                      </span>
                    </button>
                    {renderDiscussionActionButtons(th, true)}
                  </div>
                </article>
              )
            }

            const botTag = isBotDiscussion(th)

            return (
              <article key={th.id} className="card">
                <div className="card-header">
                  <div className="row" style={{ gap: 7, minWidth: 0 }}>
                    {isResolvedThread ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        style={{ padding: 2 }}
                        onClick={() => toggleExpandedResolved(th.id)}
                        aria-expanded
                        title="Collapse resolved discussion"
                      >
                        <ChevronIcon collapsed={false} size={12} />
                      </button>
                    ) : null}
                    {th.at?.path ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs mono truncate"
                        style={{ padding: 0, color: 'var(--fg-info)', maxWidth: 420 }}
                        onClick={() => onJumpToFile(th.at!.path)}
                        title={`Jump to ${th.at.path} in Code tab`}
                      >
                        {th.at.path}
                        {th.at.line ? `:${th.at.line}` : th.at.oldLine ? `:L${th.at.oldLine}` : ''}
                      </button>
                    ) : (
                      <span style={{ color: 'var(--fg-secondary)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>General discussion</span>
                    )}
                    {th.resolvable ? (
                      <span className={`pill ${th.resolved ? 'pill-success' : 'pill-warning'}`}>
                        {th.resolved ? 'Resolved' : 'Unresolved'}
                      </span>
                    ) : null}
                    {botTag ? <span className="pill">Bot</span> : null}
                  </div>
                  {renderDiscussionActionButtons(th, false)}
                </div>

                <div>
                  {th.notes.map((n, idx) => {
                    const isEditing = editingNote?.kind === 'note' && editingNote.id === n.id
                    return (
                      <div
                        key={n.id}
                        className="card-pad stack"
                        style={{
                          gap: 5,
                          borderTop: idx > 0 ? '1px solid var(--bd-subtle)' : undefined,
                          background: 'var(--bg-primary)',
                        }}
                      >
                        <div className="row-between">
                          <div className="row" style={{ gap: 6 }}>
                            <Avatar username={n.author} size={18} />
                            <strong>{n.author}</strong>
                            <span style={{ color: 'var(--fg-tertiary)', fontSize: 'var(--text-xs)' }}>{formatRelativeTime(n.createdAt)}</span>
                          </div>
                          {canEditAuthor(n.author) && !isEditing ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              disabled={busy}
                              title="Edit comment"
                              onClick={() => setEditingNote({ kind: 'note', id: n.id, body: n.body })}
                            >
                              <PenIcon />
                              <span>Edit</span>
                            </button>
                          ) : null}
                        </div>
                        <div style={{ paddingLeft: 24 }}>
                          {isEditing ? (
                            <div className="stack" style={{ gap: 6 }}>
                              <textarea
                                className="textarea"
                                rows={2}
                                autoFocus
                                value={editingNote.body}
                                onChange={(e) => setEditingNote({ kind: 'note', id: n.id, body: e.target.value })}
                                onKeyDown={(e) => {
                                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && editingNote.body.trim() && !busy) {
                                    e.preventDefault()
                                    void submitEdit()
                                  } else if (e.key === 'Escape') {
                                    setEditingNote(null)
                                  }
                                }}
                              />
                              <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                                <button type="button" className="btn btn-xs" onClick={() => setEditingNote(null)}>
                                  Cancel
                                </button>
                                <button type="button" className="btn btn-xs btn-primary" disabled={busy || !editingNote.body.trim()} onClick={() => void submitEdit()}>
                                  Save
                                </button>
                              </div>
                            </div>
                          ) : (
                            <MarkdownView source={n.body} onOpenLink={onOpenLink} />
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>

                <div className="card-pad" style={{ borderTop: '1px solid var(--bd-subtle)' }}>
                  {replyingId === th.id ? (
                    <div className="stack" style={{ gap: 8 }}>
                      <textarea
                        className="textarea"
                        rows={2}
                        autoFocus
                        placeholder="Write a reply… (Cmd/Ctrl+Enter to post)"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && replyText.trim() && !busy) {
                            e.preventDefault()
                            void submitReply(th.id, false)
                          } else if (e.key === 'Escape') {
                            setReplyingId(null)
                            setReplyText('')
                          }
                        }}
                      />
                      <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setReplyingId(null)
                            setReplyText('')
                          }}
                        >
                          Cancel
                        </button>
                        <button type="button" className="btn btn-sm" disabled={busy || !replyText.trim()} onClick={() => void submitReply(th.id, true)}>
                          Save draft
                        </button>
                        <button type="button" className="btn btn-sm btn-primary" disabled={busy || !replyText.trim()} onClick={() => void submitReply(th.id, false)}>
                          Reply
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '2px 4px' }}
                      onClick={() => {
                        setReplyingId(th.id)
                        setReplyText('')
                      }}
                    >
                      Reply to thread…
                    </button>
                  )}
                </div>
              </article>
            )
          })
        )}

        {/* New general comment */}
        <section className="card card-pad stack" style={{ gap: 8 }}>
          <h3 className="section-heading">New comment</h3>
          <textarea
            className="textarea"
            rows={3}
            placeholder="Leave a general review comment (Markdown supported · Cmd/Ctrl+Enter to post)…"
            value={newComment}
            onChange={(e) => setNewComment(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && newComment.trim() && !busy) {
                e.preventDefault()
                void submitComment(false)
              }
            }}
          />
          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" className="btn btn-sm" disabled={busy || !newComment.trim()} onClick={() => void submitComment(true)}>
              Save as draft
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy || !newComment.trim()} onClick={() => void submitComment(false)}>
              Post comment
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
