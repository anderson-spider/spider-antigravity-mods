// Pure adaptive sync, focus/visibility recovery, cross-cache reconciliation, and pipeline transition helpers.
// Must remain DOM-free and erasableSyntaxOnly-compliant so Node 22.18+ tests can import it directly.
import type { DetailTab, DiffFile, MrDetail, MrListItem, OpenTab } from '../types.ts'

export const ACTIVE_PIPELINE_STATUSES: ReadonlySet<string> = new Set([
  'created',
  'waiting_for_resource',
  'preparing',
  'waiting_for_callback',
  'pending',
  'running',
  'scheduled',
])

export const CHECKING_MERGE_STATUSES: ReadonlySet<string> = new Set(['checking', 'unchecked'])

export const LIST_POLL_ACTIVE_FOCUSED_MS = 18_000
export const LIST_POLL_FOCUSED_MS = 30_000
export const LIST_POLL_BLURRED_MS = 60_000
export const DETAIL_POLL_ACTIVE_FOCUSED_MS = 10_000
export const DETAIL_POLL_ACTIVE_BLURRED_MS = 25_000
export const DETAIL_TTL_MS = 30_000
export const TAB_STALE_MS = 10_000
export const FOCUS_COOLDOWN_MS = 3_000
export const BACKOFF_STEPS_MS: readonly number[] = [30_000, 60_000, 120_000, 300_000]

export type SyncMode = 'paused' | 'hidden' | 'backoff' | 'live' | 'idle'

export type SyncIntervalContext = {
  autoRefresh: boolean
  hidden: boolean
  focused: boolean
  mrs: readonly MrListItem[]
  activeDetail: MrDetail | null
  activeTab: Pick<OpenTab, 'pipelineStatus'> | null
  listErrors: number
  detailErrors: number
}

export type SyncIntervals = {
  mode: SyncMode
  listMs: number | null
  detailMs: number | null
}

export function isPipelineActive(status?: string | null): boolean {
  return Boolean(status && ACTIVE_PIPELINE_STATUSES.has(status.toLowerCase()))
}

export function isMrChecking(mergeStatus?: string | null): boolean {
  return Boolean(mergeStatus && CHECKING_MERGE_STATUSES.has(mergeStatus.toLowerCase()))
}

export function computeBackoffMs(consecutiveErrors: number, baseMs: number): number {
  if (consecutiveErrors <= 0) return baseMs
  const idx = Math.min(consecutiveErrors - 1, BACKOFF_STEPS_MS.length - 1)
  const step = BACKOFF_STEPS_MS[idx] ?? BACKOFF_STEPS_MS[BACKOFF_STEPS_MS.length - 1]!
  return Math.max(baseMs, step)
}

export function computeNextIntervals(ctx: SyncIntervalContext): SyncIntervals {
  if (!ctx.autoRefresh) {
    return { mode: 'paused', listMs: null, detailMs: null }
  }
  if (ctx.hidden) {
    return { mode: 'hidden', listMs: null, detailMs: null }
  }

  const activePipelineStatus = ctx.activeDetail ? ctx.activeDetail.pipeline?.status : ctx.activeTab?.pipelineStatus
  const detailIsLive = Boolean(
    ctx.activeTab && (isPipelineActive(activePipelineStatus) || isMrChecking(ctx.activeDetail?.mergeStatus)),
  )
  const listHasActive = ctx.mrs.some((m) => isPipelineActive(m.pipeline?.status) || isMrChecking(m.mergeStatus))

  const baseListMs = !ctx.focused
    ? LIST_POLL_BLURRED_MS
    : listHasActive || detailIsLive
      ? LIST_POLL_ACTIVE_FOCUSED_MS
      : LIST_POLL_FOCUSED_MS

  const baseDetailMs = detailIsLive
    ? ctx.focused
      ? DETAIL_POLL_ACTIVE_FOCUSED_MS
      : DETAIL_POLL_ACTIVE_BLURRED_MS
    : null

  const listMs = computeBackoffMs(ctx.listErrors, baseListMs)
  const detailMs = baseDetailMs !== null ? computeBackoffMs(ctx.detailErrors, baseDetailMs) : null

  const mode: SyncMode =
    ctx.listErrors > 0
      ? 'backoff'
      : detailIsLive || listHasActive
        ? 'live'
        : 'idle'

  return { mode, listMs, detailMs }
}

export function computeRemainingMs(lastAttemptAt: number, intervalMs: number | null, nowMs: number): number | null {
  if (intervalMs === null) return null
  const elapsed = Math.max(0, nowMs - lastAttemptAt)
  return Math.max(0, intervalMs - elapsed)
}

export function shouldRevalidateOnFocus(params: {
  hidden: boolean
  autoRefresh: boolean
  lastFocusSyncAt: number
  nowMs: number
  cooldownMs?: number
}): boolean {
  if (params.hidden || !params.autoRefresh) return false
  if (params.nowMs < params.lastFocusSyncAt) return true
  const cooldown = params.cooldownMs ?? FOCUS_COOLDOWN_MS
  return params.nowMs - params.lastFocusSyncAt >= cooldown
}

export function isDetailStale(fetchedAtMs: number | undefined, nowMs: number, ttlMs = DETAIL_TTL_MS): boolean {
  if (fetchedAtMs === undefined) return true
  if (nowMs < fetchedAtMs) return true
  return nowMs - fetchedAtMs >= ttlMs
}

export function didMrChangeBetweenListAndDetail(listItem: MrListItem, detail: MrDetail): boolean {
  if (listItem.title !== detail.title) return true
  if (listItem.state.toLowerCase() !== detail.state.toLowerCase()) return true
  if (Boolean(listItem.draft) !== Boolean(detail.draft)) return true
  if (listItem.sha && detail.sha && listItem.sha !== detail.sha) return true
  if (listItem.updatedAt && detail.updatedAt && listItem.updatedAt !== detail.updatedAt) return true
  if (listItem.conflicts !== Boolean(detail.conflicts)) return true
  if (listItem.mergeStatus && detail.mergeStatus && listItem.mergeStatus.toLowerCase() !== detail.mergeStatus.toLowerCase()) {
    return true
  }
  if (listItem.pipeline) {
    if (!detail.pipeline) return true
    if (listItem.pipeline.status.toLowerCase() !== detail.pipeline.status.toLowerCase()) return true
    if (listItem.pipeline.id !== undefined && listItem.pipeline.id !== detail.pipeline.id) return true
  }
  return false
}

export function shouldRefreshTabOnSwitch(
  cachedAtMs: number | undefined,
  nowMs: number,
  listItem: MrListItem | undefined,
  cachedDetail: MrDetail | undefined,
  staleMs = TAB_STALE_MS,
): boolean {
  if (!cachedDetail || cachedAtMs === undefined) return true
  if (nowMs < cachedAtMs || nowMs - cachedAtMs >= staleMs) return true
  if (listItem && didMrChangeBetweenListAndDetail(listItem, cachedDetail)) return true
  return false
}

export function reconcileTabsFromList(tabs: readonly OpenTab[], mrs: readonly MrListItem[]): OpenTab[] {
  if (tabs.length === 0 || mrs.length === 0) return tabs as OpenTab[]
  const byId = new Map<string, MrListItem>()
  for (const mr of mrs) byId.set(mr.id, mr)

  let changed = false
  const next = tabs.map((tab) => {
    const mr = byId.get(tab.id)
    if (!mr) return tab
    const nextPipelineStatus = mr.pipeline?.status
    if (tab.title === mr.title && tab.state === mr.state && tab.pipelineStatus === nextPipelineStatus) {
      return tab
    }
    changed = true
    return {
      ...tab,
      title: mr.title,
      state: mr.state,
      pipelineStatus: nextPipelineStatus,
    }
  })

  return changed ? next : (tabs as OpenTab[])
}

function pipelinesEqual(a: MrListItem['pipeline'], b: MrListItem['pipeline']): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.id === b.id && a.status === b.status && a.url === b.url
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function approvalsEqual(a: MrListItem['approvals'], b: MrListItem['approvals']): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.approved === b.approved && a.left === b.left && a.required === b.required && stringArraysEqual(a.by, b.by)
}

export function reconcileListFromDetail(mrs: readonly MrListItem[], detail: MrDetail): MrListItem[] {
  const id = `${detail.host}:${detail.project}:${detail.iid}`
  const idx = mrs.findIndex((m) => m.id === id)
  if (idx === -1) return mrs as MrListItem[]

  const existing = mrs[idx]!
  const nextPipeline = detail.pipeline
    ? {
        id: detail.pipeline.id,
        status: detail.pipeline.status,
        ...(detail.pipeline.url ? { url: detail.pipeline.url } : {}),
      }
    : undefined

  const nextApprovals = detail.approvals
    ? {
        ...existing.approvals,
        approved: detail.approvals.approved,
        left: detail.approvals.left,
        by: detail.approvals.by,
      }
    : existing.approvals

  const nextDraft = Boolean(detail.draft)
  const nextSha = detail.sha ? detail.sha : existing.sha
  const nextUpdatedAt = detail.updatedAt || existing.updatedAt
  const nextConflicts = detail.conflicts ?? existing.conflicts
  const nextMergeStatus = detail.mergeStatus !== undefined ? detail.mergeStatus : existing.mergeStatus

  if (
    existing.title === detail.title &&
    existing.state === detail.state &&
    existing.draft === nextDraft &&
    existing.sha === nextSha &&
    existing.updatedAt === nextUpdatedAt &&
    existing.conflicts === nextConflicts &&
    existing.mergeStatus === nextMergeStatus &&
    pipelinesEqual(existing.pipeline, nextPipeline) &&
    approvalsEqual(existing.approvals, nextApprovals)
  ) {
    return mrs as MrListItem[]
  }

  const patched: MrListItem = {
    ...existing,
    title: detail.title,
    state: detail.state,
    draft: nextDraft,
    ...(nextSha !== undefined ? { sha: nextSha } : {}),
    updatedAt: nextUpdatedAt,
    conflicts: nextConflicts,
    ...(nextMergeStatus !== undefined ? { mergeStatus: nextMergeStatus } : {}),
    pipeline: nextPipeline,
    approvals: nextApprovals,
  }

  const next = [...mrs]
  next[idx] = patched
  return next
}

export function shouldInvalidateDiff(
  cachedDiffSha: string | undefined,
  detailSha: string | undefined,
  hasCachedDiff = true,
): boolean {
  if (!hasCachedDiff) return false
  if (!detailSha) return false
  if (!cachedDiffSha) return true
  return cachedDiffSha !== detailSha
}

export type BackgroundTickSnapshot = SyncIntervalContext & {
  actionBusy: boolean
  listInFlight: boolean
  detailInFlight: boolean
  lastListAttemptAt: number
  lastDetailAttemptAt: number
}

export type BackgroundTickPlan = {
  intervals: SyncIntervals
  runList: boolean
  runDetail: boolean
  listRemainingMs: number | null
  detailRemainingMs: number | null
}

export function planBackgroundTick(snapshot: BackgroundTickSnapshot, nowMs: number): BackgroundTickPlan {
  const intervals = computeNextIntervals(snapshot)
  const listRemainingMs = computeRemainingMs(snapshot.lastListAttemptAt, intervals.listMs, nowMs)
  const detailRemainingMs = computeRemainingMs(snapshot.lastDetailAttemptAt, intervals.detailMs, nowMs)

  if (!snapshot.autoRefresh || snapshot.hidden || snapshot.actionBusy) {
    return {
      intervals,
      runList: false,
      runDetail: false,
      listRemainingMs,
      detailRemainingMs,
    }
  }

  const runList = listRemainingMs !== null && listRemainingMs === 0 && !snapshot.listInFlight
  const runDetail =
    detailRemainingMs !== null &&
    detailRemainingMs === 0 &&
    Boolean(snapshot.activeTab && snapshot.activeDetail) &&
    !snapshot.detailInFlight

  return {
    intervals,
    runList,
    runDetail,
    listRemainingMs,
    detailRemainingMs,
  }
}

export type FocusResumeSnapshot = {
  hidden: boolean
  autoRefresh: boolean
  actionBusy: boolean
  lastFocusSyncAt: number
  hasActiveTab: boolean
  cooldownMs?: number
}

export type FocusResumePlan = {
  shouldSync: boolean
  refreshList: boolean
  refreshDetail: boolean
}

export function planFocusResume(snapshot: FocusResumeSnapshot, nowMs: number): FocusResumePlan {
  if (
    snapshot.actionBusy ||
    !shouldRevalidateOnFocus({
      hidden: snapshot.hidden,
      autoRefresh: snapshot.autoRefresh,
      lastFocusSyncAt: snapshot.lastFocusSyncAt,
      nowMs,
      cooldownMs: snapshot.cooldownMs,
    })
  ) {
    return { shouldSync: false, refreshList: false, refreshDetail: false }
  }
  return {
    shouldSync: true,
    refreshList: true,
    refreshDetail: snapshot.hasActiveTab,
  }
}

export type PostListParams = {
  mrs: readonly MrListItem[]
  openTabs: readonly OpenTab[]
  activeTab: OpenTab | null
  activeDetail: MrDetail | null
  activeDetailFetchedAtMs: number | undefined
  detailTtlMs?: number
  detailErrors?: number
  lastDetailAttemptAt?: number
  detailIntervalMs?: number | null
}

export type PostListPlan = {
  nextTabs: OpenTab[]
  shouldRefreshActiveDetail: boolean
  reason: 'none' | 'missing' | 'stale' | 'diverged' | 'backoff'
}

export function planPostListActions(params: PostListParams, nowMs: number): PostListPlan {
  const nextTabs = reconcileTabsFromList(params.openTabs, params.mrs)
  if (!params.activeTab) {
    return { nextTabs, shouldRefreshActiveDetail: false, reason: 'none' }
  }
  const detailErrors = params.detailErrors ?? 0
  if (detailErrors > 0) {
    const backoffMs = params.detailIntervalMs ?? computeBackoffMs(detailErrors, DETAIL_TTL_MS)
    const remainingMs = computeRemainingMs(params.lastDetailAttemptAt ?? 0, backoffMs, nowMs)
    if (remainingMs !== null && remainingMs > 0) {
      return { nextTabs, shouldRefreshActiveDetail: false, reason: 'backoff' }
    }
  }
  if (!params.activeDetail) {
    return { nextTabs, shouldRefreshActiveDetail: true, reason: 'missing' }
  }
  const listItem = params.mrs.find((m) => m.id === params.activeTab!.id)
  if (listItem && didMrChangeBetweenListAndDetail(listItem, params.activeDetail)) {
    return { nextTabs, shouldRefreshActiveDetail: true, reason: 'diverged' }
  }
  if (isDetailStale(params.activeDetailFetchedAtMs, nowMs, params.detailTtlMs)) {
    return { nextTabs, shouldRefreshActiveDetail: true, reason: 'stale' }
  }
  return { nextTabs, shouldRefreshActiveDetail: false, reason: 'none' }
}

export type PostDetailParams = {
  prevDetail: MrDetail | undefined
  nextDetail: MrDetail
  mrs: readonly MrListItem[]
  detailTab: DetailTab
  cachedDiffSha: string | undefined
  hasCachedDiff: boolean
}

export type PostDetailPlan = {
  nextMrs: MrListItem[]
  pipelineTransitionedToTerminal: boolean
  diffInvalidated: boolean
  shouldReloadDiff: boolean
}

export function planPostDetailActions(params: PostDetailParams): PostDetailPlan {
  const nextMrs = reconcileListFromDetail(params.mrs, params.nextDetail)
  const pipelineTransitionedToTerminal = Boolean(
    params.prevDetail &&
      isPipelineActive(params.prevDetail.pipeline?.status) &&
      !isPipelineActive(params.nextDetail.pipeline?.status),
  )
  const diffInvalidated = shouldInvalidateDiff(params.cachedDiffSha, params.nextDetail.sha, params.hasCachedDiff)
  const shouldReloadDiff = Boolean(params.detailTab === 'code' && (diffInvalidated || !params.hasCachedDiff))

  return {
    nextMrs,
    pipelineTransitionedToTerminal,
    diffInvalidated,
    shouldReloadDiff,
  }
}

export type SummaryTransitionInput = {
  prevPipelineId: number | null
  prevJobStatuses: ReadonlyMap<number, string>
  prevExpandedJobId: number | null
  nextPipeline: MrDetail['pipeline']
}

export type SummaryTransitionResult = {
  nextPipelineId: number | null
  nextJobStatuses: Map<number, string>
  nextExpandedJobId: number | null
  shouldAutoLoadErrors: boolean
  shouldRefreshExpandedLog: boolean
}

export function reconcileSummaryPipelineState(input: SummaryTransitionInput): SummaryTransitionResult {
  const nextPipelineId = input.nextPipeline?.id ?? null
  const jobs = input.nextPipeline?.jobs ?? []
  const nextJobStatuses = new Map<number, string>()
  for (const job of jobs) {
    nextJobStatuses.set(job.id, job.status.toLowerCase())
  }

  const pipelineChanged = input.prevPipelineId !== nextPipelineId
  const expandedExistsInNext = input.prevExpandedJobId !== null && nextJobStatuses.has(input.prevExpandedJobId)

  if (pipelineChanged || (input.prevExpandedJobId !== null && !expandedExistsInNext)) {
    const firstFailed = jobs.find((j) => j.status.toLowerCase() === 'failed')
    const nextExpandedJobId = firstFailed ? firstFailed.id : null
    return {
      nextPipelineId,
      nextJobStatuses,
      nextExpandedJobId,
      shouldAutoLoadErrors: nextExpandedJobId !== null,
      shouldRefreshExpandedLog: false,
    }
  }

  if (input.prevExpandedJobId === null) {
    const newlyFailed = jobs.find((j) => {
      const nextSt = j.status.toLowerCase()
      const prevSt = input.prevJobStatuses.get(j.id)
      return nextSt === 'failed' && prevSt !== 'failed'
    })
    if (newlyFailed) {
      return {
        nextPipelineId,
        nextJobStatuses,
        nextExpandedJobId: newlyFailed.id,
        shouldAutoLoadErrors: true,
        shouldRefreshExpandedLog: false,
      }
    }
    return {
      nextPipelineId,
      nextJobStatuses,
      nextExpandedJobId: null,
      shouldAutoLoadErrors: false,
      shouldRefreshExpandedLog: false,
    }
  }

  const prevStatus = input.prevJobStatuses.get(input.prevExpandedJobId)
  const nextStatus = nextJobStatuses.get(input.prevExpandedJobId)
  const transitionedFromActive = Boolean(prevStatus && isPipelineActive(prevStatus) && nextStatus !== prevStatus)
  const transitionedToFailed = Boolean(prevStatus !== undefined && prevStatus !== 'failed' && nextStatus === 'failed')
  const shouldRefreshExpandedLog = Boolean(isPipelineActive(nextStatus) || transitionedFromActive || transitionedToFailed)

  return {
    nextPipelineId,
    nextJobStatuses,
    nextExpandedJobId: input.prevExpandedJobId,
    shouldAutoLoadErrors: false,
    shouldRefreshExpandedLog,
  }
}

export function shouldAutoLoadExpandedJob(expandedJobId: number | null, autoLoadedJobId: number | null): boolean {
  return expandedJobId !== null && autoLoadedJobId !== expandedJobId
}

export type TabTarget = Pick<OpenTab, 'id' | 'host' | 'project' | 'iid'>

export function resolveBootstrapRefreshTarget(
  initialSelection: { host: string; project: string; iid: number } | undefined,
  currentActiveTab: TabTarget | null,
  hasCachedDetail: (tabId: string) => boolean,
): { target: TabTarget | null; silent: boolean } {
  const target: TabTarget | null = initialSelection
    ? {
        id: `${initialSelection.host}:${initialSelection.project}:${initialSelection.iid}`,
        host: initialSelection.host,
        project: initialSelection.project,
        iid: initialSelection.iid,
      }
    : currentActiveTab
  if (!target) return { target: null, silent: true }
  return {
    target,
    silent: hasCachedDetail(target.id),
  }
}

export type DiffCompletionPlan =
  | { action: 'noop' }
  | { action: 'retry' }
  | { action: 'cache'; stampSha: string | null }

export function resolveDiffCompletion(params: {
  expectedSha: string
  latestSha: string
  hasFiles: boolean
}): DiffCompletionPlan {
  if (!params.hasFiles) return { action: 'noop' }
  if (params.latestSha && params.expectedSha !== params.latestSha) {
    return { action: 'retry' }
  }
  return {
    action: 'cache',
    stampSha: params.expectedSha ? params.expectedSha : null,
  }
}

export type TabSyncErrorState = {
  errorCountsById: Record<string, number>
  syncErrorsById: Record<string, string>
}

export function recordDetailFetchResult(
  state: TabSyncErrorState,
  tabId: string,
  outcome: { ok: true } | { ok: false; message: string; silent: boolean },
): { nextState: TabSyncErrorState; errorCount: number; syncError: string | null; toastMessage: string | null } {
  if (outcome.ok) {
    const nextCounts = { ...state.errorCountsById }
    const nextErrors = { ...state.syncErrorsById }
    delete nextCounts[tabId]
    delete nextErrors[tabId]
    return {
      nextState: { errorCountsById: nextCounts, syncErrorsById: nextErrors },
      errorCount: 0,
      syncError: null,
      toastMessage: null,
    }
  }
  const errorCount = (state.errorCountsById[tabId] ?? 0) + 1
  return {
    nextState: {
      errorCountsById: { ...state.errorCountsById, [tabId]: errorCount },
      syncErrorsById: { ...state.syncErrorsById, [tabId]: outcome.message },
    },
    errorCount,
    syncError: outcome.message,
    toastMessage: outcome.silent ? null : outcome.message,
  }
}

export function clearDetailTabError(state: TabSyncErrorState, tabId: string): TabSyncErrorState {
  if (!(tabId in state.errorCountsById) && !(tabId in state.syncErrorsById)) return state
  const nextCounts = { ...state.errorCountsById }
  const nextErrors = { ...state.syncErrorsById }
  delete nextCounts[tabId]
  delete nextErrors[tabId]
  return { errorCountsById: nextCounts, syncErrorsById: nextErrors }
}

export type TabCacheSnapshot = {
  detailsById: Record<string, MrDetail>
  diffsById: Record<string, DiffFile[]>
  detailFetchedAt: Record<string, number>
  diffSha: Record<string, string>
  detailAttemptAtById: Record<string, number>
  errorState: TabSyncErrorState
}

export function purgeTabCacheSnapshot(snapshot: TabCacheSnapshot, ids: readonly string[]): TabCacheSnapshot {
  if (ids.length === 0) return snapshot
  const nextDetails = { ...snapshot.detailsById }
  const nextDiffs = { ...snapshot.diffsById }
  const nextFetchedAt = { ...snapshot.detailFetchedAt }
  const nextDiffSha = { ...snapshot.diffSha }
  const nextAttemptAt = { ...snapshot.detailAttemptAtById }
  const nextErrorCounts = { ...snapshot.errorState.errorCountsById }
  const nextSyncErrors = { ...snapshot.errorState.syncErrorsById }
  for (const id of ids) {
    delete nextDetails[id]
    delete nextDiffs[id]
    delete nextFetchedAt[id]
    delete nextDiffSha[id]
    delete nextAttemptAt[id]
    delete nextErrorCounts[id]
    delete nextSyncErrors[id]
  }
  return {
    detailsById: nextDetails,
    diffsById: nextDiffs,
    detailFetchedAt: nextFetchedAt,
    diffSha: nextDiffSha,
    detailAttemptAtById: nextAttemptAt,
    errorState: {
      errorCountsById: nextErrorCounts,
      syncErrorsById: nextSyncErrors,
    },
  }
}
