import {
  BACKOFF_STEPS_MS,
  DETAIL_POLL_ACTIVE_BLURRED_MS,
  DETAIL_POLL_ACTIVE_FOCUSED_MS,
  DETAIL_TTL_MS,
  FOCUS_COOLDOWN_MS,
  LIST_POLL_ACTIVE_FOCUSED_MS,
  LIST_POLL_BLURRED_MS,
  LIST_POLL_FOCUSED_MS,
  TAB_STALE_MS,
  clearDetailTabError,
  computeBackoffMs,
  computeNextIntervals,
  computeRemainingMs,
  didMrChangeBetweenListAndDetail,
  isDetailStale,
  isMrChecking,
  isPipelineActive,
  planBackgroundTick,
  planFocusResume,
  planPostDetailActions,
  planPostListActions,
  purgeTabCacheSnapshot,
  reconcileListFromDetail,
  reconcileSummaryPipelineState,
  reconcileTabsFromList,
  recordDetailFetchResult,
  resolveBootstrapRefreshTarget,
  resolveDiffCompletion,
  shouldAutoLoadExpandedJob,
  shouldInvalidateDiff,
  shouldRefreshTabOnSwitch,
  shouldRevalidateOnFocus,
  type TabSyncErrorState,
} from '../ui/src/lib/sync.ts'
import type { DiffFile, MrDetail, MrListItem, OpenTab } from '../ui/src/types.ts'
import { expect, test } from './expect.ts'

const makeMr = (overrides: Partial<MrListItem> = {}): MrListItem => ({
  id: 'gitlab.example.com:group/project:10',
  host: 'gitlab.example.com',
  project: 'group/project',
  iid: 10,
  title: 'Add adaptive sync',
  state: 'opened',
  draft: false,
  involvement: 'authored',
  isAuthored: true,
  isReviewing: false,
  author: { username: 'dev' },
  assignees: [],
  reviewers: ['reviewer'],
  sourceBranch: 'feat/sync',
  targetBranch: 'main',
  sha: 'aaa111',
  updatedAt: '2026-11-30T10:00:00Z',
  conflicts: false,
  mergeStatus: 'mergeable',
  labels: [],
  pipeline: { id: 500, status: 'success' },
  url: 'https://gitlab.example.com/group/project/-/merge_requests/10',
  ...overrides,
})

const makeDetail = (overrides: Partial<MrDetail> = {}): MrDetail => ({
  iid: 10,
  host: 'gitlab.example.com',
  project: 'group/project',
  currentUser: 'dev',
  title: 'Add adaptive sync',
  description: 'Sync fixes',
  state: 'opened',
  draft: false,
  source: 'feat/sync',
  target: 'main',
  sha: 'aaa111',
  author: 'dev',
  assignees: [],
  reviewers: ['reviewer'],
  labels: [],
  mergeStatus: 'mergeable',
  conflicts: false,
  discussionsResolved: true,
  createdAt: '2026-11-30T09:00:00Z',
  updatedAt: '2026-11-30T10:00:00Z',
  fetchedAt: '2026-11-30T10:00:05Z',
  pipeline: {
    id: 500,
    status: 'success',
    jobs: [{ id: 1, name: 'test', stage: 'test', status: 'success' }],
    downstream: [],
  },
  blockers: [],
  discussions: [],
  drafts: [],
  url: 'https://gitlab.example.com/group/project/-/merge_requests/10',
  ...overrides,
})

const makeTab = (overrides: Partial<OpenTab> = {}): OpenTab => ({
  id: 'gitlab.example.com:group/project:10',
  host: 'gitlab.example.com',
  project: 'group/project',
  iid: 10,
  title: 'Add adaptive sync',
  state: 'opened',
  pipelineStatus: 'success',
  ...overrides,
})

test('isPipelineActive and isMrChecking match all GitLab non-terminal and checking states', () => {
  for (const st of ['created', 'waiting_for_resource', 'preparing', 'waiting_for_callback', 'pending', 'running', 'scheduled', 'RUNNING']) {
    expect(isPipelineActive(st)).toBe(true)
  }
  for (const st of ['success', 'failed', 'canceled', 'skipped', 'manual', '', undefined, null]) {
    expect(isPipelineActive(st)).toBe(false)
  }
  expect(isMrChecking('checking')).toBe(true)
  expect(isMrChecking('unchecked')).toBe(true)
  expect(isMrChecking('mergeable')).toBe(false)
})

test('computeNextIntervals adapts cadence for paused, hidden, live active CI, blurred, idle, and exponential backoff', () => {
  expect(
    computeNextIntervals({
      autoRefresh: false,
      hidden: false,
      focused: true,
      mrs: [makeMr({ pipeline: { id: 1, status: 'running' } })],
      activeDetail: makeDetail({ pipeline: { id: 1, status: 'running', jobs: [], downstream: [] } }),
      activeTab: makeTab({ pipelineStatus: 'running' }),
      listErrors: 0,
      detailErrors: 0,
    }),
  ).toEqual({ mode: 'paused', listMs: null, detailMs: null })

  expect(
    computeNextIntervals({
      autoRefresh: true,
      hidden: true,
      focused: true,
      mrs: [makeMr({ pipeline: { id: 1, status: 'running' } })],
      activeDetail: makeDetail({ pipeline: { id: 1, status: 'running', jobs: [], downstream: [] } }),
      activeTab: makeTab({ pipelineStatus: 'running' }),
      listErrors: 0,
      detailErrors: 0,
    }),
  ).toEqual({ mode: 'hidden', listMs: null, detailMs: null })

  // Focused + active pipeline on open MR
  expect(
    computeNextIntervals({
      autoRefresh: true,
      hidden: false,
      focused: true,
      mrs: [makeMr({ pipeline: { id: 500, status: 'running' } })],
      activeDetail: makeDetail({ pipeline: { id: 500, status: 'running', jobs: [], downstream: [] } }),
      activeTab: makeTab({ pipelineStatus: 'running' }),
      listErrors: 0,
      detailErrors: 0,
    }),
  ).toEqual({
    mode: 'live',
    listMs: LIST_POLL_ACTIVE_FOCUSED_MS,
    detailMs: DETAIL_POLL_ACTIVE_FOCUSED_MS,
  })

  // Blurred + checking mergeStatus
  expect(
    computeNextIntervals({
      autoRefresh: true,
      hidden: false,
      focused: false,
      mrs: [makeMr()],
      activeDetail: makeDetail({ mergeStatus: 'checking' }),
      activeTab: makeTab(),
      listErrors: 0,
      detailErrors: 0,
    }),
  ).toEqual({
    mode: 'live',
    listMs: LIST_POLL_BLURRED_MS,
    detailMs: DETAIL_POLL_ACTIVE_BLURRED_MS,
  })

  // Idle focused vs idle blurred
  expect(
    computeNextIntervals({
      autoRefresh: true,
      hidden: false,
      focused: true,
      mrs: [makeMr()],
      activeDetail: makeDetail(),
      activeTab: makeTab(),
      listErrors: 0,
      detailErrors: 0,
    }),
  ).toEqual({ mode: 'idle', listMs: LIST_POLL_FOCUSED_MS, detailMs: null })

  expect(
    computeNextIntervals({
      autoRefresh: true,
      hidden: false,
      focused: false,
      mrs: [makeMr()],
      activeDetail: makeDetail(),
      activeTab: makeTab(),
      listErrors: 0,
      detailErrors: 0,
    }),
  ).toEqual({ mode: 'idle', listMs: LIST_POLL_BLURRED_MS, detailMs: null })

  // Exponential backoff steps and cap
  expect(computeBackoffMs(0, 10_000)).toBe(10_000)
  expect(computeBackoffMs(1, 10_000)).toBe(BACKOFF_STEPS_MS[0])
  expect(computeBackoffMs(2, 10_000)).toBe(BACKOFF_STEPS_MS[1])
  expect(computeBackoffMs(3, 10_000)).toBe(BACKOFF_STEPS_MS[2])
  expect(computeBackoffMs(4, 10_000)).toBe(BACKOFF_STEPS_MS[3])
  expect(computeBackoffMs(99, 10_000)).toBe(BACKOFF_STEPS_MS[3])

  const backoffIntervals = computeNextIntervals({
    autoRefresh: true,
    hidden: false,
    focused: true,
    mrs: [makeMr()],
    activeDetail: makeDetail({ pipeline: { id: 500, status: 'running', jobs: [], downstream: [] } }),
    activeTab: makeTab({ pipelineStatus: 'running' }),
    listErrors: 2,
    detailErrors: 3,
  })
  expect(backoffIntervals).toEqual({ mode: 'backoff', listMs: 60_000, detailMs: 120_000 })
})

test('wall-clock expiration triggers immediately after hidden/sleep period and gates on actionBusy/inFlight', () => {
  const t0 = 1_000_000
  // Hidden for 120s -> 0 background calls while hidden
  const whileHidden = planBackgroundTick(
    {
      autoRefresh: true,
      hidden: true,
      focused: false,
      actionBusy: false,
      listInFlight: false,
      detailInFlight: false,
      lastListAttemptAt: t0,
      lastDetailAttemptAt: t0,
      listErrors: 0,
      detailErrors: 0,
      mrs: [makeMr({ pipeline: { id: 500, status: 'running' } })],
      activeDetail: makeDetail({ pipeline: { id: 500, status: 'running', jobs: [], downstream: [] } }),
      activeTab: makeTab({ pipelineStatus: 'running' }),
    },
    t0 + 120_000,
  )
  expect(whileHidden.runList).toBe(false)
  expect(whileHidden.runDetail).toBe(false)

  // Visible again after 120s -> wall-clock expired, both list & active detail run immediately
  const onReturn = planBackgroundTick(
    {
      autoRefresh: true,
      hidden: false,
      focused: true,
      actionBusy: false,
      listInFlight: false,
      detailInFlight: false,
      lastListAttemptAt: t0,
      lastDetailAttemptAt: t0,
      listErrors: 0,
      detailErrors: 0,
      mrs: [makeMr({ pipeline: { id: 500, status: 'running' } })],
      activeDetail: makeDetail({ pipeline: { id: 500, status: 'running', jobs: [], downstream: [] } }),
      activeTab: makeTab({ pipelineStatus: 'running' }),
    },
    t0 + 120_000,
  )
  expect(onReturn.runList).toBe(true)
  expect(onReturn.runDetail).toBe(true)
  expect(onReturn.listRemainingMs).toBe(0)
  expect(onReturn.detailRemainingMs).toBe(0)

  // Deferred while actionBusy or in-flight
  const deferred = planBackgroundTick(
    {
      autoRefresh: true,
      hidden: false,
      focused: true,
      actionBusy: true,
      listInFlight: false,
      detailInFlight: false,
      lastListAttemptAt: t0,
      lastDetailAttemptAt: t0,
      listErrors: 0,
      detailErrors: 0,
      mrs: [makeMr()],
      activeDetail: makeDetail(),
      activeTab: makeTab(),
    },
    t0 + 120_000,
  )
  expect(deferred.runList).toBe(false)
  expect(deferred.runDetail).toBe(false)

  expect(computeRemainingMs(t0, 30_000, t0 + 12_000)).toBe(18_000)
  expect(computeRemainingMs(t0, null, t0 + 12_000)).toBeNull()
})

test('focus/visibility/host resume enforces cooldown, hidden guard, and refreshes both list and active MR detail', () => {
  const t0 = 500_000
  expect(shouldRevalidateOnFocus({ hidden: true, autoRefresh: true, lastFocusSyncAt: 0, nowMs: t0 })).toBe(false)
  expect(shouldRevalidateOnFocus({ hidden: false, autoRefresh: false, lastFocusSyncAt: 0, nowMs: t0 })).toBe(false)
  expect(shouldRevalidateOnFocus({ hidden: false, autoRefresh: true, lastFocusSyncAt: t0 - 1_000, nowMs: t0 })).toBe(false)
  expect(
    shouldRevalidateOnFocus({ hidden: false, autoRefresh: true, lastFocusSyncAt: t0 - FOCUS_COOLDOWN_MS, nowMs: t0 }),
  ).toBe(true)

  // Simultaneous visibilitychange + focus + hostcontextchanged within 3s only triggers once
  const first = planFocusResume(
    { hidden: false, autoRefresh: true, actionBusy: false, lastFocusSyncAt: 0, hasActiveTab: true },
    t0,
  )
  expect(first).toEqual({ shouldSync: true, refreshList: true, refreshDetail: true })

  const duplicate = planFocusResume(
    { hidden: false, autoRefresh: true, actionBusy: false, lastFocusSyncAt: t0, hasActiveTab: true },
    t0 + 500,
  )
  expect(duplicate).toEqual({ shouldSync: false, refreshList: false, refreshDetail: false })

  const afterCooldown = planFocusResume(
    { hidden: false, autoRefresh: true, actionBusy: false, lastFocusSyncAt: t0, hasActiveTab: false },
    t0 + FOCUS_COOLDOWN_MS,
  )
  expect(afterCooldown).toEqual({ shouldSync: true, refreshList: true, refreshDetail: false })
})

test('bidirectional reconciliation keeps openTabs, mrs, and active detail synchronized', () => {
  const tabs = [makeTab({ title: 'Old title', pipelineStatus: 'running' })]
  const mrs = [makeMr({ title: 'New title', pipeline: { id: 500, status: 'failed' } })]

  const syncedTabs = reconcileTabsFromList(tabs, mrs)
  expect(syncedTabs[0]?.title).toBe('New title')
  expect(syncedTabs[0]?.pipelineStatus).toBe('failed')
  // Preserves reference when nothing changed
  expect(reconcileTabsFromList(syncedTabs, mrs)).toBe(syncedTabs)

  const updatedDetail = makeDetail({
    title: 'Detail newest title',
    draft: true,
    sha: 'bbb222',
    updatedAt: '2026-11-30T10:05:00Z',
    conflicts: true,
    mergeStatus: 'cannot_be_merged',
    pipeline: { id: 501, status: 'running', jobs: [], downstream: [] },
    approvals: { approved: true, left: 0, by: ['reviewer'] },
  })
  const patchedMrs = reconcileListFromDetail(mrs, updatedDetail)
  expect(patchedMrs[0]?.title).toBe('Detail newest title')
  expect(patchedMrs[0]?.draft).toBe(true)
  expect(patchedMrs[0]?.sha).toBe('bbb222')
  expect(patchedMrs[0]?.conflicts).toBe(true)
  expect(patchedMrs[0]?.pipeline?.id).toBe(501)
  expect(patchedMrs[0]?.pipeline?.status).toBe('running')
  expect(patchedMrs[0]?.approvals?.approved).toBe(true)
})

test('list-vs-detail divergence, SWR tab switch, and post-list refresh planning detect every stale path', () => {
  const listMr = makeMr()
  const detail = makeDetail()
  expect(didMrChangeBetweenListAndDetail(listMr, detail)).toBe(false)
  expect(didMrChangeBetweenListAndDetail(makeMr({ sha: 'ccc333' }), detail)).toBe(true)
  expect(didMrChangeBetweenListAndDetail(makeMr({ pipeline: { id: 500, status: 'failed' } }), detail)).toBe(true)
  expect(didMrChangeBetweenListAndDetail(makeMr({ pipeline: { id: 501, status: 'success' } }), detail)).toBe(true)
  expect(didMrChangeBetweenListAndDetail(makeMr({ updatedAt: '2026-11-30T10:02:00Z' }), detail)).toBe(true)
  expect(didMrChangeBetweenListAndDetail(makeMr({ mergeStatus: 'checking' }), detail)).toBe(true)
  // REST list fallback omits pipeline -> must not cause spurious divergence loop
  expect(didMrChangeBetweenListAndDetail(makeMr({ pipeline: undefined }), detail)).toBe(false)

  const t0 = 2_000_000
  expect(shouldRefreshTabOnSwitch(t0, t0 + 2_000, listMr, detail)).toBe(false)
  expect(shouldRefreshTabOnSwitch(t0, t0 + TAB_STALE_MS, listMr, detail)).toBe(true)
  expect(shouldRefreshTabOnSwitch(t0, t0 + 2_000, makeMr({ sha: 'newsha' }), detail)).toBe(true)
  expect(shouldRefreshTabOnSwitch(undefined, t0, listMr, detail)).toBe(true)

  expect(isDetailStale(t0, t0 + DETAIL_TTL_MS - 1)).toBe(false)
  expect(isDetailStale(t0, t0 + DETAIL_TTL_MS)).toBe(true)

  const postDiverged = planPostListActions(
    {
      mrs: [makeMr({ pipeline: { id: 500, status: 'failed' } })],
      openTabs: [makeTab()],
      activeTab: makeTab(),
      activeDetail: detail,
      activeDetailFetchedAtMs: t0,
    },
    t0 + 2_000,
  )
  expect(postDiverged.shouldRefreshActiveDetail).toBe(true)
  expect(postDiverged.reason).toBe('diverged')
  expect(postDiverged.nextTabs[0]?.pipelineStatus).toBe('failed')

  const postStale = planPostListActions(
    {
      mrs: [listMr],
      openTabs: [makeTab()],
      activeTab: makeTab(),
      activeDetail: detail,
      activeDetailFetchedAtMs: t0,
    },
    t0 + DETAIL_TTL_MS,
  )
  expect(postStale.shouldRefreshActiveDetail).toBe(true)
  expect(postStale.reason).toBe('stale')
})

test('SHA change invalidates cached diff and pipeline completion triggers list sync', () => {
  expect(shouldInvalidateDiff('aaa111', 'aaa111', true)).toBe(false)
  expect(shouldInvalidateDiff('aaa111', 'bbb222', true)).toBe(true)
  expect(shouldInvalidateDiff('aaa111', 'bbb222', false)).toBe(false)

  const runningDetail = makeDetail({ sha: 'aaa111', pipeline: { id: 500, status: 'running', jobs: [], downstream: [] } })
  const finishedNewCommitDetail = makeDetail({
    sha: 'bbb222',
    pipeline: { id: 501, status: 'success', jobs: [{ id: 2, name: 'test', stage: 'test', status: 'success' }], downstream: [] },
  })

  const post = planPostDetailActions({
    prevDetail: runningDetail,
    nextDetail: finishedNewCommitDetail,
    mrs: [makeMr({ sha: 'aaa111', pipeline: { id: 500, status: 'running' } })],
    detailTab: 'code',
    cachedDiffSha: 'aaa111',
    hasCachedDiff: true,
  })
  expect(post.pipelineTransitionedToTerminal).toBe(true)
  expect(post.diffInvalidated).toBe(true)
  expect(post.shouldReloadDiff).toBe(true)
  expect(post.nextMrs[0]?.sha).toBe('bbb222')
  expect(post.nextMrs[0]?.pipeline?.status).toBe('success')
})

test('reconcileSummaryPipelineState refreshes running job logs, catches final transition, and auto-expands new failed jobs', () => {
  // 1. Expanded job is running -> refreshes log on each poll
  const whileRunning = reconcileSummaryPipelineState({
    prevPipelineId: 500,
    prevJobStatuses: new Map([[10, 'running']]),
    prevExpandedJobId: 10,
    nextPipeline: { id: 500, status: 'running', jobs: [{ id: 10, name: 'build', stage: 'build', status: 'running' }], downstream: [] },
  })
  expect(whileRunning.nextExpandedJobId).toBe(10)
  expect(whileRunning.shouldRefreshExpandedLog).toBe(true)
  expect(whileRunning.shouldAutoLoadErrors).toBe(false)

  // 2. Expanded job transitions running -> failed -> one final refresh
  const justFailed = reconcileSummaryPipelineState({
    prevPipelineId: 500,
    prevJobStatuses: whileRunning.nextJobStatuses,
    prevExpandedJobId: 10,
    nextPipeline: { id: 500, status: 'failed', jobs: [{ id: 10, name: 'build', stage: 'build', status: 'failed' }], downstream: [] },
  })
  expect(justFailed.nextExpandedJobId).toBe(10)
  expect(justFailed.shouldRefreshExpandedLog).toBe(true)

  // 3. Subsequent poll on same failed job -> terminal unchanged, no redundant re-fetch
  const stillFailed = reconcileSummaryPipelineState({
    prevPipelineId: 500,
    prevJobStatuses: justFailed.nextJobStatuses,
    prevExpandedJobId: 10,
    nextPipeline: { id: 500, status: 'failed', jobs: [{ id: 10, name: 'build', stage: 'build', status: 'failed' }], downstream: [] },
  })
  expect(stillFailed.shouldRefreshExpandedLog).toBe(false)

  // 4. New pipeline starts and fails on job 20 -> switches expandedJobId to 20 and auto-loads errors
  const newPipelineFailed = reconcileSummaryPipelineState({
    prevPipelineId: 500,
    prevJobStatuses: stillFailed.nextJobStatuses,
    prevExpandedJobId: 10,
    nextPipeline: { id: 501, status: 'failed', jobs: [{ id: 20, name: 'lint', stage: 'test', status: 'failed' }], downstream: [] },
  })
  expect(newPipelineFailed.nextPipelineId).toBe(501)
  expect(newPipelineFailed.nextExpandedJobId).toBe(20)
  expect(newPipelineFailed.shouldAutoLoadErrors).toBe(true)

  // 5. Nothing expanded yet and job transitions running -> failed -> auto-expands & loads errors
  const newlyFailedUnexpanded = reconcileSummaryPipelineState({
    prevPipelineId: 502,
    prevJobStatuses: new Map([[30, 'running']]),
    prevExpandedJobId: null,
    nextPipeline: { id: 502, status: 'failed', jobs: [{ id: 30, name: 'unit', stage: 'test', status: 'failed' }], downstream: [] },
  })
  expect(newlyFailedUnexpanded.nextExpandedJobId).toBe(30)
  expect(newlyFailedUnexpanded.shouldAutoLoadErrors).toBe(true)
})

test('dashboard sync helpers handle per-tab error isolation, toast suppression, and full cache purge', () => {
  const idA = 'gitlab.example.com:group/project:10'
  const idB = 'gitlab.example.com:group/project:20'

  // Background error does not spam toasts; manual refresh reports toast and resets backoff per tab
  let errorState: TabSyncErrorState = { errorCountsById: {}, syncErrorsById: {} }

  const silentErr = recordDetailFetchResult(errorState, idA, { ok: false, message: '502 Bad Gateway', silent: true })
  errorState = silentErr.nextState
  expect(silentErr.toastMessage).toBeNull()
  expect(silentErr.syncError).toBe('502 Bad Gateway')
  expect(silentErr.errorCount).toBe(1)
  expect(errorState.errorCountsById[idB]).toBeUndefined()
  expect(errorState.syncErrorsById[idB]).toBeUndefined()

  const manualErr = recordDetailFetchResult(errorState, idA, { ok: false, message: 'Manual failure', silent: false })
  errorState = manualErr.nextState
  expect(manualErr.toastMessage).toBe('Manual failure')
  expect(manualErr.syncError).toBe('Manual failure')
  expect(manualErr.errorCount).toBe(2)

  // Clearing or succeeding on tab A clears its errors without touching tab B
  const errB = recordDetailFetchResult(errorState, idB, { ok: false, message: 'Tab B error', silent: true })
  errorState = errB.nextState
  const recoveredA = recordDetailFetchResult(errorState, idA, { ok: true })
  errorState = recoveredA.nextState
  expect(recoveredA.errorCount).toBe(0)
  expect(recoveredA.syncError).toBeNull()
  expect(errorState.errorCountsById[idA]).toBeUndefined()
  expect(errorState.errorCountsById[idB]).toBe(1)
  expect(errorState.syncErrorsById[idB]).toBe('Tab B error')

  errorState = clearDetailTabError(errorState, idB)
  expect(errorState.errorCountsById[idB]).toBeUndefined()
  expect(errorState.syncErrorsById[idB]).toBeUndefined()

  // closeTab purges all per-tab caches & error state so reopening never serves stale detail/diff
  const snapshot = purgeTabCacheSnapshot(
    {
      detailsById: { [idA]: makeDetail({ sha: 'sha1' }), [idB]: makeDetail({ iid: 20, sha: 'sha2' }) },
      diffsById: {
        [idA]: [{ oldPath: 'a.ts', newPath: 'a.ts', status: 'M', diff: '@@', tooLarge: false, collapsed: false, additions: 1, deletions: 0 }],
      },
      detailFetchedAt: { [idA]: 1000, [idB]: 2000 },
      diffSha: { [idA]: 'sha1' },
      detailAttemptAtById: { [idA]: 1000, [idB]: 2000 },
      errorState: { errorCountsById: { [idA]: 2 }, syncErrorsById: { [idA]: 'stale err' } },
    },
    [idA],
  )
  expect(snapshot.detailsById[idA]).toBeUndefined()
  expect(snapshot.diffsById[idA]).toBeUndefined()
  expect(snapshot.detailFetchedAt[idA]).toBeUndefined()
  expect(snapshot.diffSha[idA]).toBeUndefined()
  expect(snapshot.detailAttemptAtById[idA]).toBeUndefined()
  expect(snapshot.errorState.errorCountsById[idA]).toBeUndefined()
  expect(snapshot.errorState.syncErrorsById[idA]).toBeUndefined()
  expect(snapshot.detailsById[idB]?.iid).toBe(20)
})

test('planBackgroundTick never runs background detail poll before initial activeDetail loads', () => {
  const plan = planBackgroundTick(
    {
      autoRefresh: true,
      hidden: false,
      focused: true,
      actionBusy: false,
      listInFlight: false,
      detailInFlight: false,
      lastListAttemptAt: 1_000_000,
      lastDetailAttemptAt: 0,
      listErrors: 0,
      detailErrors: 0,
      mrs: [makeMr({ pipeline: { id: 500, status: 'running' } })],
      activeDetail: null,
      activeTab: makeTab({ pipelineStatus: 'running' }),
    },
    1_005_000,
  )
  expect(plan.runDetail).toBe(false)
})

test('shouldAutoLoadExpandedJob suppresses duplicate errors load when job was manually expanded', () => {
  // Initial mount with auto-expanded failed job (autoLoadedJobId === null) -> auto-loads 'errors'
  expect(shouldAutoLoadExpandedJob(10, null)).toBe(true)
  // Manual click sets autoLoadedJobId = jobId before setExpandedJobId(jobId) -> no duplicate 'errors' call
  expect(shouldAutoLoadExpandedJob(10, 10)).toBe(false)
  // Collapsed job (expandedJobId === null) -> no load
  expect(shouldAutoLoadExpandedJob(null, 10)).toBe(false)
})

test('resolveBootstrapRefreshTarget resolves ontoolresult initialSelection rather than stale activeTab', () => {
  const active20 = makeTab({ id: 'gitlab.example.com:group/project:20', iid: 20 })
  const sel10 = { host: 'gitlab.example.com', project: 'group/project', iid: 10 }

  // Re-delivery with initialSelection=!10 while !20 is active -> targets !10, silent when cached
  const cachedRes = resolveBootstrapRefreshTarget(sel10, active20, (id) => id.endsWith(':10'))
  expect(cachedRes.target?.iid).toBe(10)
  expect(cachedRes.silent).toBe(true)

  // Re-delivery targeting uncached or failed tab -> foreground silent: false
  const uncachedRes = resolveBootstrapRefreshTarget(sel10, active20, () => false)
  expect(uncachedRes.target?.iid).toBe(10)
  expect(uncachedRes.silent).toBe(false)

  // Re-delivery without initialSelection -> refreshes active tab, foreground if previous load failed
  const sameFailed = resolveBootstrapRefreshTarget(undefined, active20, () => false)
  expect(sameFailed.target?.iid).toBe(20)
  expect(sameFailed.silent).toBe(false)

  const noTarget = resolveBootstrapRefreshTarget(undefined, null, () => false)
  expect(noTarget.target).toBeNull()
})

test('resolveDiffCompletion discards stale in-flight diff on SHA advance and shouldInvalidateDiff catches empty-to-nonempty SHA', () => {
  // In-flight diff started at sha-v1, detail advanced to sha-v2 before diff completed -> retry, do not cache
  expect(resolveDiffCompletion({ expectedSha: 'sha-v1', latestSha: 'sha-v2', hasFiles: true })).toEqual({ action: 'retry' })
  // Initial diff started without SHA, detail arrived with sha-123 while in-flight -> retry
  expect(resolveDiffCompletion({ expectedSha: '', latestSha: 'sha-123', hasFiles: true })).toEqual({ action: 'retry' })
  // Matching non-empty SHA -> cache and stamp expectedSha
  expect(resolveDiffCompletion({ expectedSha: 'sha-v2', latestSha: 'sha-v2', hasFiles: true })).toEqual({
    action: 'cache',
    stampSha: 'sha-v2',
  })
  // Both empty -> cache without stamping an empty SHA
  expect(resolveDiffCompletion({ expectedSha: '', latestSha: '', hasFiles: true })).toEqual({
    action: 'cache',
    stampSha: null,
  })
  // Empty cached SHA invalidates as soon as detail.sha arrives
  expect(shouldInvalidateDiff('', 'new-sha-123', true)).toBe(true)
  expect(shouldInvalidateDiff(undefined, 'new-sha-123', true)).toBe(true)
  expect(shouldInvalidateDiff(undefined, undefined, true)).toBe(false)
})

test('planPostListActions enforces detail backoff and computeNextIntervals separates list pill mode from detail errors', () => {
  const t0 = 3_000_000
  const runningMr = makeMr({ pipeline: { id: 500, status: 'running' } })
  const runningDetail = makeDetail({ pipeline: { id: 500, status: 'running', jobs: [], downstream: [] } })

  // List healthy (listErrors=0), detail failing (detailErrors=3 -> 120s backoff): list pill stays 'live'
  const intervals = computeNextIntervals({
    autoRefresh: true,
    hidden: false,
    focused: true,
    mrs: [runningMr],
    activeDetail: runningDetail,
    activeTab: makeTab({ pipelineStatus: 'running' }),
    listErrors: 0,
    detailErrors: 3,
  })
  expect(intervals).toEqual({ mode: 'live', listMs: LIST_POLL_ACTIVE_FOCUSED_MS, detailMs: 120_000 })

  // 18s after detail failed (102s remaining in 120s backoff), list refresh must NOT hammer detail
  const duringBackoff = planPostListActions(
    {
      mrs: [makeMr({ pipeline: { id: 500, status: 'failed' } })],
      openTabs: [makeTab()],
      activeTab: makeTab(),
      activeDetail: runningDetail,
      activeDetailFetchedAtMs: t0 - 60_000,
      detailErrors: 3,
      lastDetailAttemptAt: t0,
      detailIntervalMs: intervals.detailMs,
    },
    t0 + 18_000,
  )
  expect(duringBackoff.shouldRefreshActiveDetail).toBe(false)
  expect(duringBackoff.reason).toBe('backoff')

  // Once 120s backoff elapses, post-list check allows refresh again
  const afterBackoff = planPostListActions(
    {
      mrs: [makeMr({ pipeline: { id: 500, status: 'failed' } })],
      openTabs: [makeTab()],
      activeTab: makeTab(),
      activeDetail: runningDetail,
      activeDetailFetchedAtMs: t0 - 60_000,
      detailErrors: 3,
      lastDetailAttemptAt: t0,
      detailIntervalMs: intervals.detailMs,
    },
    t0 + 120_000,
  )
  expect(afterBackoff.shouldRefreshActiveDetail).toBe(true)
  expect(afterBackoff.reason).toBe('diverged')
})

test('shouldRevalidateOnFocus/isDetailStale handle backwards clock skew and reconcileListFromDetail preserves reference when unchanged', () => {
  expect(
    shouldRevalidateOnFocus({ hidden: false, autoRefresh: true, lastFocusSyncAt: 500_000, nowMs: 400_000 }),
  ).toBe(true)
  expect(isDetailStale(500_000, 400_000)).toBe(true)
  expect(shouldRefreshTabOnSwitch(500_000, 400_000, makeMr(), makeDetail())).toBe(true)

  const mrs = [makeMr()]
  const sameDetail = makeDetail()
  expect(reconcileListFromDetail(mrs, sameDetail)).toBe(mrs)
})
