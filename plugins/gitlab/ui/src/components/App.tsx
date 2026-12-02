import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ServerBridge } from '../bridge.ts'
import type { RunAction } from '../lib/actions.ts'
import {
  buildAttachContext,
  buildDiffLineContextItem,
  buildDiscussionContextItem,
  buildFixDiscussionPrompt,
  buildFixJobPrompt,
  buildHandoffPrompt,
  buildHandoffRef,
  buildJobContextItem,
  buildMrContextItem,
  composeChatContextPayload,
  getHandoffButtons,
  resolveHandoffMode,
  resolveHandoffOutcomeToast,
  toggleChatContextItem,
  upsertChatContextItem,
  type ChatContextItem,
  type HandoffActionKind,
  type HandoffKind,
} from '../lib/handoff.ts'
import { formatRelativeTime } from '../lib/query.ts'
import {
  clearDetailTabError,
  computeNextIntervals,
  computeRemainingMs,
  isMrChecking,
  isPipelineActive,
  planBackgroundTick,
  planFocusResume,
  planPostDetailActions,
  planPostListActions,
  purgeTabCacheSnapshot,
  recordDetailFetchResult,
  resolveBootstrapRefreshTarget,
  resolveDiffCompletion,
  shouldInvalidateDiff,
  shouldRefreshTabOnSwitch,
  type SyncMode,
  type TabSyncErrorState,
} from '../lib/sync.ts'
import type {
  ActiveRepo,
  BootstrapPayload,
  DashboardState,
  DetailTab,
  DiffFile,
  DiffMode,
  DiscussionItem,
  InvolvementFilter,
  MrDetail,
  MrDetailResponse,
  MrDiffResponse,
  MrListItem,
  MrListResponse,
  MrStateFilter,
  OpenTab,
  PipelineJob,
  SavedView,
  SortOrder,
  ToastMessage,
  WorkspaceInfo,
} from '../types.ts'
import { CodeDiffTab } from './CodeDiffTab.tsx'
import { DiscussionsTab } from './DiscussionsTab.tsx'
import {
  Avatar,
  BackIcon,
  BookOpenIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  LinkIcon,
  MaximizeIcon,
  MoreHorizontalIcon,
  PipelineGlyph,
  RefreshIcon,
  SparkleIcon,
} from './Icons.tsx'
import { MergeModal } from './MergeModal.tsx'
import { MrListColumn } from './MrListColumn.tsx'
import { SummaryTab } from './SummaryTab.tsx'

const NARROW_BREAKPOINT = 760

export function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null)
  const [bootstrapError, setBootstrapError] = useState<string | null>(null)
  const [bootstrapSeq, setBootstrapSeq] = useState(0)
  const latestBootstrapRef = useRef<BootstrapPayload | null>(null)
  latestBootstrapRef.current = bootstrap

  const { app, isConnected, error: connectError } = useApp({
    appInfo: { name: 'gitlab-mr-dashboard', version: typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev' },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolresult = (result) => {
        if (result.isError) {
          const msg = (result.content ?? [])
            .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
            .map((c) => c.text)
            .join('\n')
          setBootstrapError(msg || 'Failed to initialize dashboard.')
          return
        }
        const sc = result.structuredContent as BootstrapPayload | undefined
        if (sc) {
          latestBootstrapRef.current = sc
          setBootstrapError(sc.error ?? null)
          setBootstrap(sc)
          setBootstrapSeq((n) => n + 1)
        }
      }
    },
  })

  useHostStyles(app, app?.getHostContext())

  const bridge = useMemo(() => (app ? new ServerBridge(app) : null), [app])
  const caps = bridge?.capabilities ?? { canMessage: false, canUpdateContext: false, canOpenLinks: true }

  // Viewport width tracking for responsive split (Global) vs List <-> Detail (narrow Aux Pane)
  const shellRef = useRef<HTMLDivElement | null>(null)
  const [shellEl, setShellEl] = useState<HTMLDivElement | null>(null)
  const setShellNode = useCallback((el: HTMLDivElement | null) => {
    shellRef.current = el
    setShellEl(el)
  }, [])
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    if (!shellEl) return
    const initialWidth = shellEl.getBoundingClientRect().width
    if (initialWidth > 0) setNarrow(initialWidth < NARROW_BREAKPOINT)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < NARROW_BREAKPOINT)
    })
    ro.observe(shellEl)
    return () => ro.disconnect()
  }, [shellEl])

  // Persisted UI state
  const [persisted, setPersisted] = useState<DashboardState | null>(null)
  const [q, setQ] = useState('')
  const [stateFilter, setStateFilter] = useState<MrStateFilter>('opened')
  const [involvement, setInvolvement] = useState<InvolvementFilter>('all')
  const [sort, setSort] = useState<SortOrder>('ready')
  const [hostOrProject, setHostOrProject] = useState('all')
  const [diffMode, setDiffMode] = useState<DiffMode>('unified')
  const [showFileIndex, setShowFileIndex] = useState(true)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [listWidthPct, setListWidthPct] = useState(34)
  const [activeViewId, setActiveViewId] = useState<string | null>(null)

  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null)
  const [workspaceScoped, setWorkspaceScoped] = useState(false)
  const [configuredHosts, setConfiguredHosts] = useState<string[]>([])
  const [registeredRepos, setRegisteredRepos] = useState<ActiveRepo[]>([])
  const [usedFallbackMine, setUsedFallbackMine] = useState(false)
  const [pendingForceRemove, setPendingForceRemove] = useState<{ key: string; message: string } | null>(null)

  // Header popovers
  const [moreActionsOpen, setMoreActionsOpen] = useState(false)
  const [worktreeMenuOpen, setWorktreeMenuOpen] = useState(false)
  const moreActionsRef = useRef<HTMLDivElement | null>(null)
  const worktreeMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!moreActionsOpen && !worktreeMenuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (moreActionsOpen && moreActionsRef.current && !moreActionsRef.current.contains(target)) {
        setMoreActionsOpen(false)
      }
      if (worktreeMenuOpen && worktreeMenuRef.current && !worktreeMenuRef.current.contains(target)) {
        setWorktreeMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreActionsOpen(false)
        setWorktreeMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [moreActionsOpen, worktreeMenuOpen])

  // List state
  const [mrs, setMrs] = useState<MrListItem[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [listEnriched, setListEnriched] = useState(true)
  const [listErrors, setListErrors] = useState<{ host: string; message: string }[]>([])
  const [countdown, setCountdown] = useState(30)
  const [syncMode, setSyncMode] = useState<SyncMode>('idle')
  const [nowTick, setNowTick] = useState<number>(() => Date.now())
  const [windowFocused, setWindowFocused] = useState<boolean>(() =>
    typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? document.hasFocus() : true,
  )
  const [pageHidden, setPageHidden] = useState<boolean>(() => (typeof document !== 'undefined' ? document.hidden : false))

  // Multi-MR Tabs & Detail state
  const [openTabs, setOpenTabs] = useState<OpenTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>('summary')
  const [jumpTarget, setJumpTarget] = useState<{ path: string; seq: number } | null>(null)
  const [maximized, setMaximized] = useState(false)
  const [narrowShowDetail, setNarrowShowDetail] = useState(false)
  const [detailsById, setDetailsById] = useState<Record<string, MrDetail>>({})
  const [diffsById, setDiffsById] = useState<Record<string, DiffFile[]>>({})
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailRefreshing, setDetailRefreshing] = useState(false)
  const [detailSyncError, setDetailSyncError] = useState<string | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [handoffBusy, setHandoffBusy] = useState(false)
  const handoffBusyRef = useRef(false)
  const [fixingKey, setFixingKey] = useState<string | null>(null)
  const [attachedItems, setAttachedItems] = useState<ChatContextItem[]>([])
  const attachedIds = useMemo(() => new Set(attachedItems.map((item) => item.id)), [attachedItems])
  const [copiedHandoffKind, setCopiedHandoffKind] = useState<HandoffActionKind | null>(null)
  const copiedHandoffTimerRef = useRef<number | null>(null)
  const [copiedItemKey, setCopiedItemKey] = useState<string | null>(null)
  const copiedItemTimerRef = useRef<number | null>(null)
  const [confirmClosePending, setConfirmClosePending] = useState(false)
  const [mergeModalOpen, setMergeModalOpen] = useState(false)
  const [toasts, setToasts] = useState<ToastMessage[]>([])

  const pushToast = useCallback((title: string, detail?: string, tone: ToastMessage['tone'] = 'default') => {
    const id = Date.now() + Math.random()
    setToasts((prev) => [...prev.slice(-3), { id, title, detail, tone }])
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3500)
  }, [])

  // Apply bootstrap payload when delivered by Antigravity
  const bootstrappedRef = useRef(false)
  useEffect(() => {
    if (!bootstrap) return
    setConfiguredHosts(bootstrap.configuredHosts ?? [])
    setWorkspace(bootstrap.workspace ?? null)
    if (bootstrap.registeredRepos) setRegisteredRepos(bootstrap.registeredRepos)
    if (bootstrap.state) {
      setPersisted(bootstrap.state)
      if (!bootstrappedRef.current) {
        const p = bootstrap.state.preferences
        setStateFilter(bootstrap.initialState ?? p.state)
        setInvolvement(bootstrap.initialInvolvement ?? p.involvement)
        setSort(p.sort)
        setHostOrProject(p.hostOrProject)
        setDiffMode(p.diffMode)
        setAutoRefresh(p.autoRefresh)
        setShowFileIndex(p.showFileIndex)
        setListWidthPct(p.listWidthPct)
        setWorkspaceScoped(bootstrap.initialScope === 'project' && Boolean(bootstrap.workspace))
        bootstrappedRef.current = true
      }
    }
    if (bootstrap.initialSelection) {
      const sel = bootstrap.initialSelection
      const id = `${sel.host}:${sel.project}:${sel.iid}`
      setOpenTabs((prev) => (prev.some((t) => t.id === id) ? prev : [...prev, { id, ...sel }]))
      setActiveTabId(id)
      setNarrowShowDetail(true)
    }
  }, [bootstrap])

  // Fallback self-bootstrap if launched without an initial tool result
  useEffect(() => {
    if (!isConnected || !bridge || bootstrap || bootstrapError) return
    const timer = setTimeout(() => {
      void bridge.callTool<BootstrapPayload>('gitlab_mr_dashboard', {}).then((res) => {
        if (res.ok && res.data) {
          setBootstrap(res.data)
          setBootstrapSeq((n) => n + 1)
        } else if (!res.ok) {
          setBootstrapError(res.text)
        }
      })
    }, 350)
    return () => clearTimeout(timer)
  }, [isConnected, bridge, bootstrap, bootstrapError])

  const persistPrefs = useCallback(
    (patch: Record<string, unknown>) => {
      if (!bridge) return
      void bridge.callTool<{ state: DashboardState }>('gitlab_ui_state', { action: 'save_preferences', ...patch }).then((res) => {
        if (res.ok && res.data?.state) setPersisted(res.data.state)
      })
    },
    [bridge],
  )

  const listReqIdRef = useRef(0)
  const listInFlightRef = useRef(false)
  const lastListAttemptAtRef = useRef(0)
  const detailAttemptAtByIdRef = useRef<Record<string, number>>({})
  const lastFocusSyncAtRef = useRef(0)
  const listErrorCountRef = useRef(0)
  const detailSyncStateRef = useRef<TabSyncErrorState>({ errorCountsById: {}, syncErrorsById: {} })
  const detailsRef = useRef<Record<string, MrDetail>>({})
  const detailFetchedAtRef = useRef<Record<string, number>>({})
  const diffsRef = useRef<Record<string, DiffFile[]>>({})
  const diffShaRef = useRef<Record<string, string>>({})
  const detailInFlightRef = useRef<Map<string, number>>(new Map())
  const diffInFlightRef = useRef<Map<string, { reqId: number; sha: string }>>(new Map())
  const detailReqSeqRef = useRef(0)
  const diffReqSeqRef = useRef(0)

  const mrsRef = useRef<MrListItem[]>(mrs)
  mrsRef.current = mrs
  const openTabsRef = useRef<OpenTab[]>(openTabs)
  openTabsRef.current = openTabs
  const detailTabRef = useRef<DetailTab>(detailTab)
  detailTabRef.current = detailTab
  const autoRefreshRef = useRef<boolean>(autoRefresh)
  autoRefreshRef.current = autoRefresh
  const actionBusyRef = useRef<boolean>(actionBusy)
  actionBusyRef.current = actionBusy
  const windowFocusedRef = useRef<boolean>(windowFocused)
  windowFocusedRef.current = windowFocused
  const pageHiddenRef = useRef<boolean>(pageHidden)
  pageHiddenRef.current = pageHidden

  const activeTab = useMemo(() => openTabs.find((t) => t.id === activeTabId) ?? null, [openTabs, activeTabId])
  const activeTabRef = useRef<OpenTab | null>(activeTab)
  activeTabRef.current = activeTab

  const fetchListRef = useRef<((silent?: boolean, opts?: { resetBackoff?: boolean; coalesce?: boolean }) => Promise<void>) | null>(null)
  const loadDetailRef = useRef<
    ((tab: { id: string; host: string; project: string; iid: number }, force?: boolean, opts?: { silent?: boolean; resetBackoff?: boolean }) => Promise<void>) | null
  >(null)
  const loadDiffRef = useRef<
    ((tab: { id: string; host: string; project: string; iid: number }, force?: boolean, opts?: { silent?: boolean }) => Promise<void>) | null
  >(null)

  const purgeTabCaches = useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return
    const nextSnapshot = purgeTabCacheSnapshot(
      {
        detailsById: detailsRef.current,
        diffsById: diffsRef.current,
        detailFetchedAt: detailFetchedAtRef.current,
        diffSha: diffShaRef.current,
        detailAttemptAtById: detailAttemptAtByIdRef.current,
        errorState: detailSyncStateRef.current,
      },
      ids,
    )
    detailsRef.current = nextSnapshot.detailsById
    diffsRef.current = nextSnapshot.diffsById
    detailFetchedAtRef.current = nextSnapshot.detailFetchedAt
    diffShaRef.current = nextSnapshot.diffSha
    detailAttemptAtByIdRef.current = nextSnapshot.detailAttemptAtById
    detailSyncStateRef.current = nextSnapshot.errorState
    for (const id of ids) {
      detailInFlightRef.current.delete(id)
      diffInFlightRef.current.delete(id)
    }
    const drop = new Set(ids)
    setDetailsById((prev) => {
      let changed = false
      const next = { ...prev }
      for (const id of drop) {
        if (id in next) {
          delete next[id]
          changed = true
        }
      }
      return changed ? next : prev
    })
    setDiffsById((prev) => {
      let changed = false
      const next = { ...prev }
      for (const id of drop) {
        if (id in next) {
          delete next[id]
          changed = true
        }
      }
      return changed ? next : prev
    })
    if (activeTabRef.current && drop.has(activeTabRef.current.id)) {
      setDetailSyncError(null)
    }
  }, [])

  const loadDiff = useCallback(
    async (tab: { id: string; host: string; project: string; iid: number }, force = false, opts?: { silent?: boolean }) => {
      if (!bridge) return
      const expectedSha = detailsRef.current[tab.id]?.sha ?? ''
      const inFlight = diffInFlightRef.current.get(tab.id)
      if (!force && (diffsRef.current[tab.id] || inFlight)) return
      if (force && opts?.silent && inFlight && inFlight.sha === expectedSha) return
      const reqId = ++diffReqSeqRef.current
      diffInFlightRef.current.set(tab.id, { reqId, sha: expectedSha })
      setDiffLoading(true)
      try {
        const res = await bridge.callTool<MrDiffResponse>('gitlab_ui_diff', {
          host: tab.host,
          project: tab.project,
          iid: tab.iid,
        })
        if (diffInFlightRef.current.get(tab.id)?.reqId !== reqId) return
        if (!res.ok) {
          if (!opts?.silent) pushToast('Failed to load diff', res.text, 'error')
          return
        }
        const latestSha = detailsRef.current[tab.id]?.sha ?? ''
        const resolution = resolveDiffCompletion({
          expectedSha,
          latestSha,
          hasFiles: Boolean(res.data?.files),
        })
        if (resolution.action === 'retry') {
          diffInFlightRef.current.delete(tab.id)
          if (openTabsRef.current.some((t) => t.id === tab.id)) {
            void loadDiffRef.current?.(tab, true, opts)
          }
          return
        }
        if (resolution.action === 'cache' && res.data?.files) {
          const files = res.data.files
          diffsRef.current = { ...diffsRef.current, [tab.id]: files }
          if (resolution.stampSha) {
            diffShaRef.current[tab.id] = resolution.stampSha
          } else {
            delete diffShaRef.current[tab.id]
          }
          setDiffsById((prev) => ({ ...prev, [tab.id]: files }))
        }
      } finally {
        if (diffInFlightRef.current.get(tab.id)?.reqId === reqId) diffInFlightRef.current.delete(tab.id)
        setDiffLoading(diffInFlightRef.current.size > 0)
      }
    },
    [bridge, pushToast],
  )
  loadDiffRef.current = loadDiff

  const loadDetail = useCallback(
    async (
      tab: { id: string; host: string; project: string; iid: number },
      force = false,
      opts?: { silent?: boolean; resetBackoff?: boolean },
    ) => {
      if (!bridge) return
      if (!force && (detailsRef.current[tab.id] || detailInFlightRef.current.has(tab.id))) return
      if (force && opts?.silent && detailInFlightRef.current.has(tab.id)) return
      if (opts?.resetBackoff) {
        detailSyncStateRef.current = clearDetailTabError(detailSyncStateRef.current, tab.id)
        if (activeTabRef.current?.id === tab.id) setDetailSyncError(null)
      }
      const reqId = ++detailReqSeqRef.current
      detailInFlightRef.current.set(tab.id, reqId)
      detailAttemptAtByIdRef.current[tab.id] = Date.now()
      const hasCached = Boolean(detailsRef.current[tab.id])
      if (!hasCached && !opts?.silent) setDetailLoading(true)
      setDetailRefreshing(true)
      try {
        const res = await bridge.callTool<MrDetailResponse>('gitlab_ui_detail', {
          host: tab.host,
          project: tab.project,
          iid: tab.iid,
        })
        if (detailInFlightRef.current.get(tab.id) !== reqId) return
        if (!res.ok) {
          const outcome = recordDetailFetchResult(detailSyncStateRef.current, tab.id, {
            ok: false,
            message: res.text,
            silent: Boolean(opts?.silent),
          })
          detailSyncStateRef.current = outcome.nextState
          if (activeTabRef.current?.id === tab.id) {
            setDetailSyncError(outcome.syncError)
          }
          if (outcome.toastMessage) {
            pushToast('Failed to load MR detail', outcome.toastMessage, 'error')
          }
          return
        }
        if (res.data?.detail) {
          const outcome = recordDetailFetchResult(detailSyncStateRef.current, tab.id, { ok: true })
          detailSyncStateRef.current = outcome.nextState
          if (activeTabRef.current?.id === tab.id) {
            setDetailSyncError(null)
          }
          const d = res.data.detail
          const prevDetail = detailsRef.current[tab.id]
          const nowMs = Date.now()
          detailsRef.current = { ...detailsRef.current, [tab.id]: d }
          detailFetchedAtRef.current[tab.id] = nowMs
          setDetailsById((prev) => ({ ...prev, [tab.id]: d }))
          setOpenTabs((prev) =>
            prev.map((t) => (t.id === tab.id ? { ...t, title: d.title, state: d.state, pipelineStatus: d.pipeline?.status } : t)),
          )

          const post = planPostDetailActions({
            prevDetail,
            nextDetail: d,
            mrs: mrsRef.current,
            detailTab: detailTabRef.current,
            cachedDiffSha: diffShaRef.current[tab.id],
            hasCachedDiff: Boolean(diffsRef.current[tab.id]),
          })
          if (post.nextMrs !== mrsRef.current) {
            mrsRef.current = post.nextMrs
            setMrs(post.nextMrs)
          }

          if (post.diffInvalidated) {
            const nextDiffs = { ...diffsRef.current }
            delete nextDiffs[tab.id]
            diffsRef.current = nextDiffs
            delete diffShaRef.current[tab.id]
            setDiffsById((prev) => {
              if (!(tab.id in prev)) return prev
              const next = { ...prev }
              delete next[tab.id]
              return next
            })
          }

          if (post.shouldReloadDiff) {
            void loadDiffRef.current?.(tab, true, { silent: opts?.silent })
          }
          if (post.pipelineTransitionedToTerminal) {
            void fetchListRef.current?.(true, { coalesce: true })
          }
        }
      } finally {
        if (detailInFlightRef.current.get(tab.id) === reqId) detailInFlightRef.current.delete(tab.id)
        const currentActiveId = activeTabRef.current?.id ?? ''
        const activeInFlight = Boolean(currentActiveId && detailInFlightRef.current.has(currentActiveId))
        setDetailLoading(activeInFlight && !detailsRef.current[currentActiveId])
        setDetailRefreshing(activeInFlight)
      }
    },
    [bridge, pushToast],
  )
  loadDetailRef.current = loadDetail

  const fetchList = useCallback(
    async (silent = false, opts?: { resetBackoff?: boolean; coalesce?: boolean }) => {
      if (!bridge || configuredHosts.length === 0) return
      if (opts?.coalesce && listInFlightRef.current) return
      if (opts?.resetBackoff) listErrorCountRef.current = 0
      const reqId = ++listReqIdRef.current
      listInFlightRef.current = true
      lastListAttemptAtRef.current = Date.now()
      if (!silent) setListLoading(true)
      try {
        const args: Record<string, unknown> = { state: stateFilter }
        if (workspace && workspaceScoped) {
          args.host = workspace.host
          args.project = workspace.project
        } else if (hostOrProject === 'mine') {
          args.scope = 'mine'
        } else if (hostOrProject.startsWith('host:')) {
          args.host = hostOrProject.slice(5)
        } else if (hostOrProject.startsWith('proj:')) {
          const spec = hostOrProject.slice(5)
          const sep = spec.indexOf('|')
          if (sep > 0) {
            args.host = spec.slice(0, sep)
            args.project = spec.slice(sep + 1)
          }
        } else {
          args.scope = 'projects'
        }
        const res = await bridge.callTool<MrListResponse>('gitlab_ui_list', args)
        if (reqId !== listReqIdRef.current) return
        if (!res.ok) {
          listErrorCountRef.current += 1
          setListErrors([{ host: 'gitlab', message: res.text }])
          return
        }
        listErrorCountRef.current = 0
        if (res.data) {
          const nextMrs = res.data.mergeRequests ?? []
          mrsRef.current = nextMrs
          setMrs(nextMrs)
          setListEnriched(Boolean(res.data.enriched))
          setListErrors(res.data.errors ?? [])
          setUsedFallbackMine(Boolean(res.data.usedFallbackMine))

          const currentActive = activeTabRef.current
          const activeId = currentActive?.id
          const activeDetailForPlan = activeId ? detailsRef.current[activeId] ?? null : null
          const activeDetailErrors = activeId ? detailSyncStateRef.current.errorCountsById[activeId] ?? 0 : 0
          const activeLastDetailAttemptAt = activeId ? detailAttemptAtByIdRef.current[activeId] ?? 0 : 0
          const listIntervals = computeNextIntervals({
            autoRefresh: autoRefreshRef.current,
            hidden: pageHiddenRef.current,
            focused: windowFocusedRef.current,
            mrs: nextMrs,
            activeDetail: activeDetailForPlan,
            activeTab: currentActive,
            listErrors: listErrorCountRef.current,
            detailErrors: activeDetailErrors,
          })
          const post = planPostListActions(
            {
              mrs: nextMrs,
              openTabs: openTabsRef.current,
              activeTab: currentActive,
              activeDetail: activeDetailForPlan,
              activeDetailFetchedAtMs: activeId ? detailFetchedAtRef.current[activeId] : undefined,
              detailErrors: activeDetailErrors,
              lastDetailAttemptAt: activeLastDetailAttemptAt,
              detailIntervalMs: listIntervals.detailMs,
            },
            Date.now(),
          )
          if (post.nextTabs !== openTabsRef.current) {
            openTabsRef.current = post.nextTabs
            setOpenTabs(post.nextTabs)
          }
          if (post.shouldRefreshActiveDetail && currentActive && !actionBusyRef.current) {
            void loadDetailRef.current?.(currentActive, true, { silent: true })
          }
        }
      } finally {
        if (reqId === listReqIdRef.current) {
          listInFlightRef.current = false
          setListLoading(false)
        }
      }
    },
    [bridge, configuredHosts.length, stateFilter, workspace, workspaceScoped, hostOrProject],
  )
  fetchListRef.current = fetchList

  useEffect(() => {
    if (!isConnected || configuredHosts.length === 0) return
    void fetchList()
  }, [isConnected, configuredHosts.length, fetchList])

  // Revalidate when the host re-invokes gitlab_mr_dashboard (ontoolresult fires again)
  const handledBootstrapSeqRef = useRef(0)
  useEffect(() => {
    if (bootstrapSeq <= 0 || bootstrapSeq === handledBootstrapSeqRef.current) return
    const first = handledBootstrapSeqRef.current === 0
    handledBootstrapSeqRef.current = bootstrapSeq
    if (first || !isConnected) return
    const currentBootstrap = latestBootstrapRef.current
    const hostCount = currentBootstrap?.configuredHosts?.length ?? configuredHosts.length
    if (hostCount === 0) return
    void fetchList(true, { resetBackoff: true, coalesce: true })
    const { target, silent } = resolveBootstrapRefreshTarget(
      currentBootstrap?.initialSelection,
      activeTabRef.current,
      (tabId) => Boolean(detailsRef.current[tabId]),
    )
    if (target) {
      void loadDetail(target, true, { silent, resetBackoff: true })
    }
  }, [bootstrapSeq, isConnected, configuredHosts.length, fetchList, loadDetail])

  // Adaptive background polling & wall-clock deadline check (paused when document.hidden)
  useEffect(() => {
    const syncTick = () => {
      const now = Date.now()
      setNowTick(now)
      const currentActive = activeTabRef.current
      const activeId = currentActive?.id
      const activeDetailForTick = activeId ? detailsRef.current[activeId] ?? null : null
      const plan = planBackgroundTick(
        {
          autoRefresh: autoRefreshRef.current,
          hidden: pageHiddenRef.current || (typeof document !== 'undefined' ? document.hidden : false),
          focused: windowFocusedRef.current,
          actionBusy: actionBusyRef.current,
          listInFlight: listInFlightRef.current,
          detailInFlight: Boolean(activeId && detailInFlightRef.current.has(activeId)),
          lastListAttemptAt: lastListAttemptAtRef.current,
          lastDetailAttemptAt: activeId ? detailAttemptAtByIdRef.current[activeId] ?? 0 : 0,
          listErrors: listErrorCountRef.current,
          detailErrors: activeId ? detailSyncStateRef.current.errorCountsById[activeId] ?? 0 : 0,
          mrs: mrsRef.current,
          activeDetail: activeDetailForTick,
          activeTab: currentActive,
        },
        now,
      )
      setSyncMode(plan.intervals.mode)
      if (plan.intervals.listMs !== null) {
        const rem = computeRemainingMs(lastListAttemptAtRef.current, plan.intervals.listMs, now) ?? 0
        setCountdown(Math.max(0, Math.ceil(rem / 1000)))
      }
      if (plan.runList) {
        void fetchListRef.current?.(true, { coalesce: true })
      }
      if (plan.runDetail && currentActive && detailsRef.current[currentActive.id]) {
        void loadDetailRef.current?.(currentActive, true, { silent: true })
      }
    }

    syncTick()
    if (!autoRefresh || !isConnected || configuredHosts.length === 0 || pageHidden) return
    const id = setInterval(syncTick, 1000)
    return () => clearInterval(id)
  }, [autoRefresh, isConnected, configuredHosts.length, pageHidden, windowFocused, activeTabId, mrs, detailsById])

  // Focus, visibility, pageshow, online, and MCP App hostcontextchanged recovery
  useEffect(() => {
    if (!isConnected || configuredHosts.length === 0) return

    const triggerResume = () => {
      const hidden = typeof document !== 'undefined' ? document.hidden : false
      pageHiddenRef.current = hidden
      setPageHidden(hidden)
      const now = Date.now()
      setNowTick(now)
      const currentActive = activeTabRef.current
      const plan = planFocusResume(
        {
          hidden,
          autoRefresh: autoRefreshRef.current,
          actionBusy: actionBusyRef.current,
          lastFocusSyncAt: lastFocusSyncAtRef.current,
          hasActiveTab: Boolean(currentActive),
        },
        now,
      )
      if (!plan.shouldSync) return
      lastFocusSyncAtRef.current = now
      listErrorCountRef.current = 0
      if (currentActive) {
        detailSyncStateRef.current = clearDetailTabError(detailSyncStateRef.current, currentActive.id)
        setDetailSyncError(null)
      }
      if (plan.refreshList) {
        void fetchListRef.current?.(true, { resetBackoff: true, coalesce: true })
      }
      if (plan.refreshDetail && currentActive) {
        const hasCached = Boolean(detailsRef.current[currentActive.id])
        void loadDetailRef.current?.(currentActive, true, { silent: hasCached, resetBackoff: true })
      }
    }

    const onVisibilityChange = () => {
      const hidden = typeof document !== 'undefined' ? document.hidden : false
      pageHiddenRef.current = hidden
      setPageHidden(hidden)
      if (!hidden) triggerResume()
    }
    const onFocus = () => {
      windowFocusedRef.current = true
      setWindowFocused(true)
      triggerResume()
    }
    const onBlur = () => {
      windowFocusedRef.current = false
      setWindowFocused(false)
    }
    const onPageShow = () => {
      triggerResume()
    }
    const onOnline = () => {
      triggerResume()
    }
    const onHostContextChanged = () => {
      if (typeof document !== 'undefined' && !document.hidden) triggerResume()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('online', onOnline)
    app?.addEventListener('hostcontextchanged', onHostContextChanged)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('online', onOnline)
      app?.removeEventListener('hostcontextchanged', onHostContextChanged)
    }
  }, [app, isConnected, configuredHosts.length])

  const activeDetail = activeTab ? detailsById[activeTab.id] ?? null : null
  const activeDiff = activeTab ? diffsById[activeTab.id] ?? null : null

  useEffect(() => {
    setPendingForceRemove(null)
    setMoreActionsOpen(false)
    setConfirmClosePending(false)
    setWorktreeMenuOpen(false)
    setJumpTarget(null)
    if (copiedHandoffTimerRef.current !== null) {
      window.clearTimeout(copiedHandoffTimerRef.current)
      copiedHandoffTimerRef.current = null
    }
    if (copiedItemTimerRef.current !== null) {
      window.clearTimeout(copiedItemTimerRef.current)
      copiedItemTimerRef.current = null
    }
    setCopiedHandoffKind(null)
    setCopiedItemKey(null)
    setDetailSyncError(activeTabId ? detailSyncStateRef.current.syncErrorsById[activeTabId] ?? null : null)
    const activeInFlight = Boolean(activeTabId && detailInFlightRef.current.has(activeTabId))
    setDetailLoading(activeInFlight && !detailsRef.current[activeTabId ?? ''])
    setDetailRefreshing(activeInFlight)
  }, [activeTabId])

  useEffect(() => {
    if (!moreActionsOpen) setConfirmClosePending(false)
  }, [moreActionsOpen])

  useEffect(() => {
    return () => {
      if (copiedHandoffTimerRef.current !== null) {
        window.clearTimeout(copiedHandoffTimerRef.current)
        copiedHandoffTimerRef.current = null
      }
      if (copiedItemTimerRef.current !== null) {
        window.clearTimeout(copiedItemTimerRef.current)
        copiedItemTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!activeTabId) return
    const tab = openTabsRef.current.find((t) => t.id === activeTabId)
    if (!tab) return
    if (!detailsRef.current[tab.id]) {
      void loadDetail(tab, false)
      return
    }
    const listItem = mrsRef.current.find((m) => m.id === tab.id)
    if (shouldRefreshTabOnSwitch(detailFetchedAtRef.current[tab.id], Date.now(), listItem, detailsRef.current[tab.id])) {
      void loadDetail(tab, true, { silent: true })
    }
  }, [activeTabId, loadDetail])

  useEffect(() => {
    if (!activeTabId || detailTab !== 'code') return
    const tab = openTabsRef.current.find((t) => t.id === activeTabId)
    if (!tab) return
    const hasDiff = Boolean(diffsRef.current[tab.id])
    const staleDiff = shouldInvalidateDiff(diffShaRef.current[tab.id], detailsRef.current[tab.id]?.sha, hasDiff)
    if (!hasDiff || staleDiff) {
      void loadDiff(tab, hasDiff, { silent: hasDiff })
    }
  }, [activeTabId, detailTab, loadDiff])

  const selectMr = (mr: MrListItem) => {
    setOpenTabs((prev) =>
      prev.some((t) => t.id === mr.id)
        ? prev
        : [...prev, { id: mr.id, host: mr.host, project: mr.project, iid: mr.iid, title: mr.title, state: mr.state, pipelineStatus: mr.pipeline?.status }],
    )
    setActiveTabId(mr.id)
    setNarrowShowDetail(true)
  }

  const closeTab = (id: string) => {
    purgeTabCaches([id])
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id)
      const next = prev.filter((t) => t.id !== id)
      if (activeTabId === id) {
        const replacement = next[Math.max(0, idx - 1)]?.id ?? null
        setActiveTabId(replacement)
        if (!replacement) {
          setMaximized(false)
          setNarrowShowDetail(false)
        }
      }
      return next
    })
  }

  const handleRefreshActiveDetail = () => {
    if (!activeTab) return
    listErrorCountRef.current = 0
    detailSyncStateRef.current = clearDetailTabError(detailSyncStateRef.current, activeTab.id)
    setDetailSyncError(null)
    void loadDetail(activeTab, true, { resetBackoff: true })
    if (detailTab === 'code') void loadDiff(activeTab, true)
    void fetchList(true, { resetBackoff: true, coalesce: true })
  }

  const runAction: RunAction = async (action, extra = {}) => {
    if (!bridge || !activeTab) return false
    setActionBusy(true)
    const res = await bridge.callTool('gitlab_ui_action', {
      host: activeTab.host,
      project: activeTab.project,
      iid: activeTab.iid,
      action,
      ...extra,
    })
    setActionBusy(false)
    if (!res.ok) {
      pushToast(`Action "${action}" failed`, res.text, 'error')
      return false
    }
    pushToast(res.text || `Completed ${action}`, undefined, 'success')
    await loadDetail(activeTab, true, { resetBackoff: true })
    if (action === 'rebase') {
      const nextDiffs = { ...diffsRef.current }
      delete nextDiffs[activeTab.id]
      diffsRef.current = nextDiffs
      delete diffShaRef.current[activeTab.id]
      setDiffsById((prev) => {
        if (!(activeTab.id in prev)) return prev
        const next = { ...prev }
        delete next[activeTab.id]
        return next
      })
      if (detailTabRef.current === 'code') void loadDiff(activeTab, true)
    }
    void fetchList(true, { resetBackoff: true, coalesce: true })
    return true
  }

  const loadJobLog = async (jobId: number, mode: 'errors' | 'tail' | 'full', opts?: { silent?: boolean }): Promise<string | undefined> => {
    if (!bridge || !activeTab) return undefined
    const res = await bridge.callTool<{ text: string }>('gitlab_ui_job_log', {
      host: activeTab.host,
      project: activeTab.project,
      jobId,
      mode,
    })
    if (!res.ok) {
      if (!opts?.silent) pushToast('Failed to load job log', res.text, 'error')
      return undefined
    }
    return res.data?.text ?? res.text
  }

  // Viewed files for active MR (invalidated automatically when head SHA changes)
  const activeViewedPaths = useMemo(() => {
    if (!activeTab || !activeDetail?.sha || !persisted) return new Set<string>()
    const rec = persisted.filesViewed[activeTab.id]
    if (!rec || rec.sha !== activeDetail.sha) return new Set<string>()
    return new Set(rec.paths)
  }, [activeTab, activeDetail?.sha, persisted])

  const handleSetFileViewed = (path: string, viewed: boolean) => {
    if (!bridge || !activeTab || !activeDetail?.sha) return
    void bridge
      .callTool<{ state: DashboardState }>('gitlab_ui_state', {
        action: 'set_file_viewed',
        mrKey: activeTab.id,
        sha: activeDetail.sha,
        path,
        viewed,
      })
      .then((res) => {
        if (res.ok && res.data?.state) setPersisted(res.data.state)
      })
  }

  // Resizable split drag
  const [draggingSplit, setDraggingSplit] = useState(false)
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    setDraggingSplit(true)
    let latestPct = listWidthPct
    const onMove = (ev: MouseEvent) => {
      const rect = shellRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      const pct = Math.min(60, Math.max(22, Math.round(((ev.clientX - rect.left) / rect.width) * 100)))
      latestPct = pct
      setListWidthPct(pct)
    }
    const onUp = () => {
      setDraggingSplit(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      persistPrefs({ listWidthPct: latestPct })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const handleAddRepo = async (path: string): Promise<string | undefined> => {
    if (!bridge) return 'Not connected to MCP server.'
    const res = await bridge.callTool<{ state: DashboardState; added?: { project: string }; registeredRepos?: ActiveRepo[] }>('gitlab_ui_state', {
      action: 'add_repo',
      path,
    })
    if (!res.ok) return res.text || 'Failed to add repository.'
    if (res.data?.state) setPersisted(res.data.state)
    if (res.data?.registeredRepos) setRegisteredRepos(res.data.registeredRepos)
    pushToast(`Added repository${res.data?.added ? ` ${res.data.added.project}` : ''}`, undefined, 'success')
    void fetchList(true)
    if (activeTab) void loadDetail(activeTab, true)
    return undefined
  }

  const handleRemoveRepo = async (target: string): Promise<void> => {
    if (!bridge) return
    const res = await bridge.callTool<{ state: DashboardState; registeredRepos?: ActiveRepo[] }>('gitlab_ui_state', {
      action: 'remove_repo',
      path: target,
    })
    if (!res.ok) {
      pushToast('Failed to remove repository', res.text, 'error')
      return
    }
    if (res.data?.state) setPersisted(res.data.state)
    if (res.data?.registeredRepos) setRegisteredRepos(res.data.registeredRepos)
    pushToast('Removed repository')
    void fetchList(true)
    if (activeTab) void loadDetail(activeTab, true)
  }

  const flashCopiedHandoff = useCallback((kind: HandoffActionKind) => {
    if (copiedHandoffTimerRef.current !== null) {
      window.clearTimeout(copiedHandoffTimerRef.current)
    }
    setCopiedHandoffKind(kind)
    copiedHandoffTimerRef.current = window.setTimeout(() => {
      copiedHandoffTimerRef.current = null
      setCopiedHandoffKind(null)
    }, 1500)
  }, [])

  const flashCopiedItem = useCallback((key: string) => {
    if (copiedItemTimerRef.current !== null) {
      window.clearTimeout(copiedItemTimerRef.current)
    }
    setCopiedItemKey(key)
    copiedItemTimerRef.current = window.setTimeout(() => {
      copiedItemTimerRef.current = null
      setCopiedItemKey(null)
    }, 1500)
  }, [])

  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // Fall back to execCommand below when Clipboard API is blocked in a sandboxed iframe.
    }
    if (typeof document === 'undefined' || !document.body) return false
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.insetBlockStart = '-9999px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    try {
      ta.select()
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      ta.remove()
    }
  }

  const copyWithToast = (text: string, label: string) => {
    void copyText(text).then((copied) => {
      pushToast(copied ? label : 'Could not copy to clipboard', text, copied ? 'default' : 'error')
    })
  }

  const handleCheckoutWorktree = async () => {
    if (!bridge || !activeTab) return
    setActionBusy(true)
    const res = await bridge.callTool<{ path: string; branch: string; reused: boolean; warnings?: string[] }>('gitlab_ui_action', {
      host: activeTab.host,
      project: activeTab.project,
      iid: activeTab.iid,
      action: 'checkout_worktree',
    })
    setActionBusy(false)
    if (!res.ok) {
      pushToast('Worktree checkout failed', res.text, 'error')
      return
    }
    setPendingForceRemove(null)
    const wtPath = res.data?.path
    const copied = wtPath ? await copyText(wtPath) : false
    const warnings = res.data?.warnings ?? []
    const title = res.data?.reused
      ? copied
        ? 'Worktree synced (path copied)'
        : 'Worktree synced'
      : copied
        ? 'Worktree ready (path copied)'
        : 'Worktree ready'
    const detail = warnings.length > 0 ? `${wtPath ?? ''}\n${warnings.join(' ')}`.trim() : wtPath
    pushToast(title, detail, warnings.length > 0 ? 'warning' : 'success')
    await loadDetail(activeTab, true)
  }

  const handleRemoveWorktree = async (worktreePath: string) => {
    if (!bridge || !activeTab) return
    const key = `${activeTab.id}:${worktreePath}`
    const force = pendingForceRemove?.key === key
    setActionBusy(true)
    const res = await bridge.callTool<{ removed?: boolean; needsForce?: boolean; message?: string; warnings?: string[] }>('gitlab_ui_action', {
      host: activeTab.host,
      project: activeTab.project,
      iid: activeTab.iid,
      action: 'remove_worktree',
      worktreePath,
      ...(force ? { force: true } : {}),
    })
    setActionBusy(false)
    if (!res.ok) {
      pushToast('Failed to remove worktree', res.text, 'error')
      return
    }
    if (res.data?.needsForce && !res.data.removed) {
      const msg = res.data.message || 'Worktree has uncommitted or unpushed changes. Click again to force remove.'
      setPendingForceRemove({ key, message: msg })
      setWorktreeMenuOpen(true)
      pushToast('Confirm force removal', msg, 'warning')
      return
    }
    setPendingForceRemove(null)
    setWorktreeMenuOpen(false)
    const warnings = res.data?.warnings ?? []
    pushToast('Worktree removed', warnings.join(' ') || undefined, warnings.length > 0 ? 'warning' : 'success')
    await loadDetail(activeTab, true)
  }

  const applyChatContextItem = async (item: ChatContextItem, mode: 'toggle' | 'upsert') => {
    if (!caps.canUpdateContext) {
      const copied = await copyText(composeChatContextPayload([item]))
      if (copied) flashCopiedItem(item.id)
      pushToast(
        copied ? 'Copied context for chat' : 'Could not copy context',
        copied ? item.label : buildHandoffRef(activeDetail!),
        copied ? 'success' : 'error',
      )
      return
    }
    if (!bridge) return
    const result = mode === 'toggle' ? toggleChatContextItem(attachedItems, item) : { items: upsertChatContextItem(attachedItems, item), added: true }
    const ok = await bridge.updateContext(composeChatContextPayload(result.items))
    if (ok) {
      setAttachedItems(result.items)
      pushToast(result.added ? 'Added to chat context' : 'Removed from chat context', item.label, 'success')
    } else {
      pushToast('Could not update chat context', item.label, 'error')
    }
  }

  const handleToggleChatContext = async (item: ChatContextItem) => {
    if (!activeDetail || handoffBusyRef.current) return
    handoffBusyRef.current = true
    setHandoffBusy(true)
    try {
      await applyChatContextItem(item, 'toggle')
    } finally {
      handoffBusyRef.current = false
      setHandoffBusy(false)
    }
  }

  const handleClearChatContext = async () => {
    if (!bridge || !caps.canUpdateContext || attachedItems.length === 0 || handoffBusyRef.current) return
    handoffBusyRef.current = true
    setHandoffBusy(true)
    try {
      const ok = await bridge.updateContext('')
      if (ok) {
        setAttachedItems([])
        pushToast('Cleared chat context')
      } else {
        pushToast('Could not clear chat context', undefined, 'error')
      }
    } finally {
      handoffBusyRef.current = false
      setHandoffBusy(false)
    }
  }

  const dispatchPrompt = async (prompt: string, target: 'current' | 'new', copyKey: string) => {
    if (!activeDetail) return
    const mode = resolveHandoffMode(caps)
    const ref = buildHandoffRef(activeDetail)
    if (mode === 'copy') {
      const copied = await copyText(prompt)
      if (copied) {
        if (target === 'new' && (copyKey === 'review' || copyKey === 'fix-ci' || copyKey === 'threads' || copyKey === 'conflicts' || copyKey === 'explain')) {
          flashCopiedHandoff(copyKey)
        } else {
          flashCopiedItem(copyKey)
        }
      }
      const toast = resolveHandoffOutcomeToast({ mode, sent: false, attached: false, copied, ref, target })
      pushToast(toast.title, toast.detail, toast.tone)
      return
    }
    const sent = await bridge!.sendMessage(prompt, {
      ...(target === 'new' ? { target: 'new' as const } : {}),
      allowUnadvertised: caps.canUpdateContext,
    })
    if (sent.ok) {
      const toast = resolveHandoffOutcomeToast({ mode, sent: true, attached: false, copied: false, ref, target })
      pushToast(toast.title, toast.detail, toast.tone)
      return
    }
    const [attached, copied] = await Promise.all([
      caps.canUpdateContext ? bridge!.updateContext(prompt) : Promise.resolve(false),
      copyText(prompt),
    ])
    const toast = resolveHandoffOutcomeToast({ mode, sent: false, attached, copied, ref, target })
    pushToast(toast.title, toast.detail, toast.tone)
  }

  // Agent handoff helpers (direct/hybrid in conversation panes; copy-only fallback in global sidebar)
  const handoffToAgent = async (kind: HandoffKind) => {
    if (!activeDetail || handoffBusyRef.current) return
    if (kind === 'attach') {
      await handleToggleChatContext(buildMrContextItem(activeDetail))
      return
    }
    const mode = resolveHandoffMode(caps)
    if (mode !== 'copy' && !bridge) return

    handoffBusyRef.current = true
    setHandoffBusy(true)
    try {
      const prompt = buildHandoffPrompt(kind, activeDetail)
      await dispatchPrompt(prompt, 'new', kind)
    } finally {
      handoffBusyRef.current = false
      setHandoffBusy(false)
    }
  }

  const handleFixDiscussion = async (discussion: DiscussionItem) => {
    if (!activeDetail || handoffBusyRef.current) return
    const mode = resolveHandoffMode(caps)
    if (mode !== 'copy' && !bridge) return
    const key = `fix:discussion:${discussion.id}`
    handoffBusyRef.current = true
    setHandoffBusy(true)
    setFixingKey(key)
    try {
      const prompt = buildFixDiscussionPrompt(activeDetail, discussion)
      await dispatchPrompt(prompt, 'current', key)
    } finally {
      handoffBusyRef.current = false
      setHandoffBusy(false)
      setFixingKey(null)
    }
  }

  const handleAddDiscussionToChat = async (discussion: DiscussionItem) => {
    if (!activeDetail) return
    await handleToggleChatContext(buildDiscussionContextItem(activeDetail, discussion))
  }

  const handleFixJob = async (job: PipelineJob, cachedErrorLog?: string) => {
    if (!activeDetail || handoffBusyRef.current) return
    const mode = resolveHandoffMode(caps)
    if (mode !== 'copy' && !bridge) return
    const key = `fix:job:${job.id}`
    handoffBusyRef.current = true
    setHandoffBusy(true)
    setFixingKey(key)
    try {
      const logExcerpt = cachedErrorLog !== undefined ? cachedErrorLog : await loadJobLog(job.id, 'errors', { silent: true })
      const prompt = buildFixJobPrompt(activeDetail, job, logExcerpt)
      await dispatchPrompt(prompt, 'current', key)
    } finally {
      handoffBusyRef.current = false
      setHandoffBusy(false)
      setFixingKey(null)
    }
  }

  const handleAddJobToChat = async (job: PipelineJob, cachedErrorLog?: string) => {
    if (!activeDetail || handoffBusyRef.current) return
    const jobItem = buildJobContextItem(activeDetail, job)
    const alreadyAttached = caps.canUpdateContext && attachedIds.has(jobItem.id)
    handoffBusyRef.current = true
    setHandoffBusy(true)
    if (!alreadyAttached && cachedErrorLog === undefined) {
      setFixingKey(`chat:job:${job.id}`)
    }
    try {
      const logExcerpt =
        alreadyAttached || cachedErrorLog !== undefined
          ? cachedErrorLog
          : await loadJobLog(job.id, 'errors', { silent: true })
      await applyChatContextItem(buildJobContextItem(activeDetail, job, logExcerpt), 'toggle')
    } finally {
      handoffBusyRef.current = false
      setHandoffBusy(false)
      setFixingKey(null)
    }
  }

  const handleAddLineToChat = async (input: { path: string; line?: number; oldLine?: number; snippet: string; note?: string }) => {
    if (!activeDetail || handoffBusyRef.current) return
    handoffBusyRef.current = true
    setHandoffBusy(true)
    try {
      await applyChatContextItem(buildDiffLineContextItem(activeDetail, input), 'upsert')
    } finally {
      handoffBusyRef.current = false
      setHandoffBusy(false)
    }
  }

  if (connectError) {
    return (
      <div className="empty-state">
        <strong style={{ color: 'var(--fg-danger)' }}>MCP App connection failed</strong>
        <span>{connectError.message}</span>
      </div>
    )
  }

  if (!isConnected) {
    return <div className="empty-state">Connecting to GitLab MCP server…</div>
  }

  if (bootstrapError && configuredHosts.length === 0) {
    return (
      <div className="empty-state">
        <strong style={{ color: 'var(--fg-primary)' }}>GitLab credentials required</strong>
        <p style={{ maxWidth: 420 }}>{bootstrapError}</p>
      </div>
    )
  }

  const showList = narrow ? !narrowShowDetail : !maximized
  const showDetail = narrow ? narrowShowDetail && Boolean(activeTab) : Boolean(activeTab)
  const listWidthStyle = narrow ? '100%' : showDetail ? `${listWidthPct}%` : '100%'
  const unresolvedCount = activeDetail?.discussions.filter((d) => d.resolvable && !d.resolved).length ?? 0
  const handoffMode = resolveHandoffMode(caps)
  const handoffButtons = activeDetail
    ? getHandoffButtons(handoffMode, {
        pipelineStatus: activeDetail.pipeline?.status,
        unresolvedCount,
        conflicts: Boolean(activeDetail.conflicts),
      })
    : []
  const mrContextId = activeDetail ? `mr:${activeDetail.host}:${activeDetail.project}:${activeDetail.iid}` : null
  const mrAttached = Boolean(mrContextId && attachedIds.has(mrContextId))
  const iApproved = Boolean(
    activeDetail?.currentUser && activeDetail.approvals?.by.some((u) => u.toLowerCase() === activeDetail.currentUser!.toLowerCase()),
  )
  const isForcePending = Boolean(
    activeTab && activeDetail?.activeWorktree && pendingForceRemove?.key === `${activeTab.id}:${activeDetail.activeWorktree.path}`,
  )

  return (
    <div ref={setShellNode} className="app-shell">
      {showList ? (
        <MrListColumn
          mrs={mrs}
          loading={listLoading}
          enriched={listEnriched}
          errors={listErrors}
          configuredHosts={configuredHosts}
          registeredRepos={registeredRepos}
          usedFallbackMine={usedFallbackMine}
          workspace={workspace}
          workspaceScoped={workspaceScoped}
          selectedMrId={activeTabId}
          q={q}
          stateFilter={stateFilter}
          involvement={involvement}
          sort={sort}
          hostOrProject={hostOrProject}
          savedViews={persisted?.savedViews ?? []}
          activeViewId={activeViewId}
          autoRefresh={autoRefresh}
          countdown={countdown}
          syncMode={syncMode}
          widthStyle={listWidthStyle}
          onToggleWorkspaceScope={() => setWorkspaceScoped((v) => !v)}
          onChangeQ={(next) => {
            setQ(next)
            setActiveViewId(null)
          }}
          onChangeState={(next) => {
            setStateFilter(next)
            setActiveViewId(null)
            persistPrefs({ state: next })
          }}
          onChangeInvolvement={(next) => {
            setInvolvement(next)
            setActiveViewId(null)
            persistPrefs({ involvement: next })
          }}
          onChangeSort={(next) => {
            setSort(next)
            setActiveViewId(null)
            persistPrefs({ sort: next })
          }}
          onChangeHostOrProject={(next) => {
            setHostOrProject(next)
            setActiveViewId(null)
            persistPrefs({ hostOrProject: next })
          }}
          onApplyView={(v: SavedView) => {
            setQ(v.filters.q)
            setStateFilter(v.filters.state)
            setInvolvement(v.filters.involvement)
            setSort(v.filters.sort)
            setHostOrProject(v.filters.hostOrProject)
            setWorkspaceScoped(false)
            setActiveViewId(v.id)
            pushToast(`Loaded view "${v.name}"`)
          }}
          onSaveView={(name) => {
            if (!bridge) return
            void bridge
              .callTool<{ state: DashboardState }>('gitlab_ui_state', {
                action: 'save_view',
                name,
                q,
                state: stateFilter,
                involvement,
                sort,
                hostOrProject,
              })
              .then((res) => {
                if (res.ok && res.data?.state) {
                  setPersisted(res.data.state)
                  setActiveViewId(res.data.state.savedViews.at(-1)?.id ?? null)
                  pushToast(`Saved view "${name}"`, undefined, 'success')
                }
              })
          }}
          onDeleteView={(id) => {
            if (!bridge) return
            void bridge.callTool<{ state: DashboardState }>('gitlab_ui_state', { action: 'delete_view', id }).then((res) => {
              if (res.ok && res.data?.state) {
                setPersisted(res.data.state)
                if (activeViewId === id) setActiveViewId(null)
              }
            })
          }}
          onAddRepo={handleAddRepo}
          onRemoveRepo={handleRemoveRepo}
          onToggleAutoRefresh={() => {
            const next = !autoRefresh
            setAutoRefresh(next)
            persistPrefs({ autoRefresh: next })
          }}
          onRefresh={() => {
            listErrorCountRef.current = 0
            if (activeTab) {
              detailSyncStateRef.current = clearDetailTabError(detailSyncStateRef.current, activeTab.id)
              setDetailSyncError(null)
            }
            void fetchList(false, { resetBackoff: true })
            if (activeTab) {
              const hasCached = Boolean(detailsRef.current[activeTab.id])
              void loadDetail(activeTab, true, { silent: hasCached, resetBackoff: true })
            }
          }}
          onSelectMr={selectMr}
        />
      ) : null}

      {!narrow && showList && showDetail ? (
        <div className={`split-handle ${draggingSplit ? 'dragging' : ''}`} onMouseDown={startResize} />
      ) : null}

      {showDetail && activeTab ? (
        <main className="detail-pane">
          {/* Row 1: Multi-MR Tab Strip */}
          <div className="tabstrip">
            {narrow ? (
              <button type="button" className="btn btn-sm" onClick={() => setNarrowShowDetail(false)}>
                <BackIcon />
                List
              </button>
            ) : null}

            <div className="tabs-scroll">
              {openTabs.map((tab) => {
                const isActive = tab.id === activeTab.id
                const dotColor =
                  tab.state === 'merged'
                    ? '#8b5cf6'
                    : tab.pipelineStatus?.toLowerCase() === 'failed'
                      ? 'var(--fg-danger)'
                      : 'var(--fg-success)'
                return (
                  <div
                    key={tab.id}
                    className={`mr-tab ${isActive ? 'active' : ''}`}
                    onClick={() => setActiveTabId(tab.id)}
                    title={`${tab.project}!${tab.iid}${tab.title ? ` — ${tab.title}` : ''}`}
                  >
                    <span style={{ width: 6, height: 6, borderRadius: 999, background: dotColor, flexShrink: 0 }} />
                    <span className="mono">!{tab.iid}</span>
                    <span className="truncate">{tab.project.split('/').pop()}</span>
                    <button
                      type="button"
                      className="mr-tab-close"
                      aria-label={`Close !${tab.iid}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        closeTab(tab.id)
                      }}
                    >
                      <CloseIcon size={11} />
                    </button>
                  </div>
                )
              })}
            </div>

            {!narrow ? (
              <div className="row-nowrap" style={{ gap: 2, paddingLeft: 6, borderLeft: '1px solid var(--bd-primary)', flexShrink: 0 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  onClick={() => setMaximized((m) => !m)}
                  title={maximized ? 'Show MR list' : 'Expand detail pane'}
                  aria-label={maximized ? 'Show MR list' : 'Expand detail pane'}
                >
                  <MaximizeIcon active={maximized} />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  onClick={() => {
                    purgeTabCaches(openTabs.map((t) => t.id))
                    setOpenTabs([])
                    setActiveTabId(null)
                    setMaximized(false)
                  }}
                  title="Close all tabs"
                  aria-label="Close all tabs"
                >
                  <CloseIcon />
                </button>
              </div>
            ) : null}
          </div>

          {/* Detail Body */}
          {detailLoading && !activeDetail ? (
            <div className="empty-state">Loading !{activeTab.iid}…</div>
          ) : !activeDetail ? (
            <div className="empty-state">
              <strong style={{ color: 'var(--fg-primary)' }}>Could not load merge request details.</strong>
              {detailSyncError ? (
                <span style={{ color: 'var(--fg-secondary)', fontSize: 'var(--text-sm)', maxWidth: 420 }}>
                  {detailSyncError}
                </span>
              ) : null}
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleRefreshActiveDetail}
                disabled={detailRefreshing}
              >
                <RefreshIcon spinning={detailRefreshing} />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <>
              {/* Row 2: Compact 2-line Detail Header */}
              <header className="detail-header">
                <div className="detail-title-row">
                  <div className="detail-title-wrap">
                    <h2 className="detail-title">{activeDetail.title}</h2>
                    {activeDetail.draft ? <span className="pill">Draft</span> : null}
                    {activeDetail.state === 'merged' ? <span className="pill pill-info">Merged</span> : null}
                    {activeDetail.state === 'closed' ? <span className="pill pill-danger">Closed</span> : null}
                    {activeDetail.isProtectedTarget ? <span className="pill pill-warning">Protected target</span> : null}
                  </div>

                  {/* Primary Action Cluster + Overflow Menu */}
                  <div className="row-nowrap" style={{ gap: 5, flexShrink: 0 }}>
                    {activeDetail.state === 'opened' ? (
                      <>
                        <button
                          type="button"
                          className={`btn btn-sm ${iApproved ? 'btn-success' : ''}`}
                          disabled={actionBusy}
                          title={iApproved ? 'Remove your approval from this MR' : 'Approve this merge request'}
                          onClick={() => void runAction(iApproved ? 'unapprove' : 'approve')}
                        >
                          {iApproved ? (
                            <>
                              <CheckIcon size={12} />
                              <span>Approved</span>
                            </>
                          ) : (
                            'Approve'
                          )}
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${activeDetail.blockers.length === 0 ? 'btn-primary' : ''}`}
                          disabled={actionBusy}
                          title="Open merge options and safety checks"
                          onClick={() => setMergeModalOpen(true)}
                        >
                          Merge…
                        </button>
                      </>
                    ) : null}

                    <div ref={moreActionsRef} className="popover-wrap">
                      <button
                        type="button"
                        className={`btn btn-sm btn-icon ${moreActionsOpen ? 'btn-active' : ''}`}
                        aria-label="More MR actions"
                        title="More MR actions"
                        onClick={() => {
                          setWorktreeMenuOpen(false)
                          setMoreActionsOpen((o) => !o)
                        }}
                      >
                        <MoreHorizontalIcon />
                      </button>

                      {moreActionsOpen ? (
                        <div className="popover-menu" style={{ width: 215 }}>
                          <button
                            type="button"
                            className="menu-item"
                            disabled={handoffBusy}
                            onClick={() => {
                              setMoreActionsOpen(false)
                              void handoffToAgent('explain')
                            }}
                          >
                            <span className="row-nowrap" style={{ gap: 7 }}>
                              <BookOpenIcon />
                              <span>{handoffMode === 'copy' ? 'Copy explain MR' : 'Explain MR'}</span>
                            </span>
                            {handoffMode === 'copy' ? <CopyIcon /> : null}
                          </button>

                          {activeDetail.state === 'opened' ? (
                            <>
                              <div className="menu-sep" />
                              <button
                                type="button"
                                className="menu-item"
                                disabled={actionBusy}
                                onClick={() => {
                                  setMoreActionsOpen(false)
                                  void runAction('toggle_draft', { draft: !activeDetail.draft })
                                }}
                              >
                                <span>{activeDetail.draft ? 'Mark as ready' : 'Convert to draft'}</span>
                              </button>
                              <button
                                type="button"
                                className="menu-item"
                                disabled={actionBusy}
                                onClick={() => {
                                  setMoreActionsOpen(false)
                                  void runAction('rebase')
                                }}
                              >
                                <span className="truncate">Rebase onto {activeDetail.target}</span>
                              </button>
                            </>
                          ) : null}

                          <div className="menu-sep" />
                          <button
                            type="button"
                            className="menu-item"
                            onClick={() => {
                              setMoreActionsOpen(false)
                              copyWithToast(activeDetail.url, 'Copied MR link')
                            }}
                          >
                            <span className="row-nowrap" style={{ gap: 7 }}>
                              <LinkIcon />
                              <span>Copy link</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="menu-item"
                            onClick={() => {
                              setMoreActionsOpen(false)
                              copyWithToast(`!${activeDetail.iid}`, 'Copied MR number')
                            }}
                          >
                            <span className="row-nowrap" style={{ gap: 7 }}>
                              <CopyIcon />
                              <span>Copy !{activeDetail.iid}</span>
                            </span>
                          </button>
                          {caps.canOpenLinks ? (
                            <button
                              type="button"
                              className="menu-item"
                              onClick={() => {
                                setMoreActionsOpen(false)
                                void bridge?.openLink(activeDetail.url)
                              }}
                            >
                              <span className="row-nowrap" style={{ gap: 7 }}>
                                <ExternalLinkIcon />
                                <span>Open in GitLab</span>
                              </span>
                            </button>
                          ) : null}

                          {activeDetail.state === 'opened' ? (
                            <>
                              <div className="menu-sep" />
                              <button
                                type="button"
                                className="menu-item menu-item-danger"
                                disabled={actionBusy}
                                onClick={() => {
                                  if (!confirmClosePending) {
                                    setConfirmClosePending(true)
                                    return
                                  }
                                  setConfirmClosePending(false)
                                  setMoreActionsOpen(false)
                                  void runAction('close')
                                }}
                              >
                                <span>{confirmClosePending ? 'Confirm close?' : 'Close MR'}</span>
                              </button>
                            </>
                          ) : activeDetail.state === 'closed' ? (
                            <>
                              <div className="menu-sep" />
                              <button
                                type="button"
                                className="menu-item"
                                disabled={actionBusy}
                                onClick={() => {
                                  setMoreActionsOpen(false)
                                  void runAction('reopen')
                                }}
                              >
                                <span>Reopen MR</span>
                              </button>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      onClick={handleRefreshActiveDetail}
                      disabled={detailRefreshing}
                      title="Refresh merge request details"
                      aria-label="Refresh merge request"
                    >
                      <RefreshIcon spinning={detailRefreshing} />
                    </button>

                    {caps.canOpenLinks ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-icon"
                        onClick={() => void bridge?.openLink(activeDetail.url)}
                        title="Open this MR in GitLab"
                        aria-label="Open in GitLab"
                      >
                        <ExternalLinkIcon />
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Metadata + Branch Flow + Integrated Worktree Control */}
                <div className="detail-meta-row">
                  <div className="row" style={{ gap: 6, minWidth: 0 }}>
                    {activeDetail.author ? <Avatar username={activeDetail.author} size={16} /> : null}
                    <span style={{ color: 'var(--fg-primary)', fontWeight: 500 }}>
                      {activeDetail.authorName ?? activeDetail.author ?? 'unknown'}
                    </span>
                    <span className="meta-sep">·</span>
                    <span>updated {formatRelativeTime(activeDetail.updatedAt, nowTick)}</span>
                    <span className="meta-sep">·</span>
                    {detailRefreshing ? (
                      <span style={{ color: 'var(--fg-info)' }}>syncing…</span>
                    ) : detailSyncError ? (
                      <span style={{ color: 'var(--fg-warning)' }} title={detailSyncError}>
                        sync retry pending
                      </span>
                    ) : (
                      <span
                        title={
                          activeDetail.fetchedAt
                            ? `Last synced at ${activeDetail.fetchedAt}`
                            : 'Synced with GitLab'
                        }
                      >
                        {isPipelineActive(activeDetail.pipeline?.status) || isMrChecking(activeDetail.mergeStatus) ? (
                          <span style={{ color: 'var(--fg-info)', fontWeight: 500 }}>live</span>
                        ) : (
                          `synced ${formatRelativeTime(
                            activeDetail.fetchedAt ??
                              (detailFetchedAtRef.current[activeTab.id]
                                ? new Date(detailFetchedAtRef.current[activeTab.id]!).toISOString()
                                : undefined),
                            nowTick,
                          ) || 'just now'}`
                        )}
                      </span>
                    )}
                    <span className="meta-sep">·</span>
                    <span className="mono" title={`${activeDetail.host}/${activeDetail.project}!${activeDetail.iid}`}>
                      {activeDetail.project.split('/').pop()}!{activeDetail.iid}
                    </span>
                    <button
                      type="button"
                      className="branch-flow"
                      title={`Click to copy source branch: ${activeDetail.source}\nMerging ${activeDetail.source} into ${activeDetail.target}`}
                      onClick={() => copyWithToast(activeDetail.source, 'Copied branch name')}
                    >
                      <span className="truncate" style={{ maxWidth: 165, color: 'var(--fg-primary)' }}>
                        {activeDetail.source}
                      </span>
                      <span style={{ opacity: 0.65 }}>→</span>
                      <span className="truncate" style={{ maxWidth: 110 }}>
                        {activeDetail.target}
                      </span>
                    </button>
                  </div>

                  {/* Unified Worktree Control (replaces separate permanent worktree bar + duplicate Sync button) */}
                  <div className="row-nowrap" style={{ gap: 6, flexShrink: 0 }}>
                    {activeDetail.activeWorktree ? (
                      <div ref={worktreeMenuRef} className="popover-wrap">
                        <div className="worktree-chip-group">
                          <button
                            type="button"
                            className="worktree-chip-btn"
                            title={`Active local worktree:\n${activeDetail.activeWorktree.path}\nClick to sync or remove`}
                            onClick={() => {
                              setMoreActionsOpen(false)
                              setWorktreeMenuOpen((o) => !o)
                            }}
                          >
                            <GitBranchIcon size={12} />
                            <span className="mono truncate" style={{ maxWidth: 140 }}>
                              {activeDetail.activeWorktree.branch}
                            </span>
                            <span style={{ opacity: 0.7 }}>▾</span>
                          </button>
                          <button
                            type="button"
                            className="worktree-copy-btn"
                            title="Copy worktree path"
                            aria-label="Copy worktree path"
                            onClick={() => copyWithToast(activeDetail.activeWorktree!.path, 'Copied worktree path')}
                          >
                            <CopyIcon />
                          </button>
                        </div>

                        {worktreeMenuOpen ? (
                          <div className="popover-menu" style={{ width: 320 }}>
                            <div className="card-header" style={{ padding: '7px 10px', fontSize: 'var(--text-xs)', color: 'var(--fg-secondary)' }}>
                              <span>Local review worktree</span>
                              <span className="mono" style={{ color: 'var(--fg-info)' }}>{activeDetail.activeWorktree.branch}</span>
                            </div>
                            <div
                              className="mono"
                              style={{
                                padding: '8px 10px',
                                fontSize: 'var(--text-xs)',
                                color: 'var(--fg-secondary)',
                                wordBreak: 'break-all',
                                background: 'var(--bg-secondary)',
                                borderBottom: '1px solid var(--bd-primary)',
                                userSelect: 'text',
                              }}
                            >
                              {activeDetail.activeWorktree.path}
                            </div>
                            {isForcePending ? (
                              <div
                                style={{
                                  padding: '7px 10px',
                                  fontSize: 'var(--text-xs)',
                                  color: 'var(--fg-warning)',
                                  background: 'color-mix(in srgb, var(--fg-warning) 10%, var(--bg-primary))',
                                  borderBottom: '1px solid var(--bd-primary)',
                                }}
                              >
                                {pendingForceRemove?.message}
                              </div>
                            ) : null}
                            <div style={{ padding: 4 }}>
                              <button
                                type="button"
                                className="menu-item"
                                onClick={() => {
                                  copyWithToast(activeDetail.activeWorktree!.path, 'Copied worktree path')
                                  setWorktreeMenuOpen(false)
                                }}
                              >
                                <span>Copy worktree path</span>
                                <CopyIcon />
                              </button>
                              <button
                                type="button"
                                className="menu-item"
                                disabled={actionBusy}
                                onClick={() => {
                                  setWorktreeMenuOpen(false)
                                  void handleCheckoutWorktree()
                                }}
                              >
                                <span>Sync with latest MR commit</span>
                              </button>
                              <div className="menu-sep" />
                              <button
                                type="button"
                                className="menu-item menu-item-danger"
                                disabled={actionBusy}
                                onClick={() => void handleRemoveWorktree(activeDetail.activeWorktree!.path)}
                              >
                                <span>{isForcePending ? 'Force remove worktree?' : 'Remove worktree'}</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={actionBusy || !activeDetail.localRepoPath}
                        title={
                          activeDetail.localRepoPath
                            ? 'Create an isolated git worktree for this MR and copy its path'
                            : 'Register this repository in Repos to enable local worktree checkout'
                        }
                        onClick={() => void handleCheckoutWorktree()}
                      >
                        <GitBranchIcon size={12} />
                        <span>Checkout worktree</span>
                      </button>
                    )}
                  </div>
                </div>
              </header>

              {/* Row 3: Unified Sub-tabs + Pipeline Status + Agent Handoff Actions */}
              <div className="detail-tabs-bar">
                <div className="underline-tabs" role="tablist" aria-label="Merge request sections">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTab === 'summary'}
                    className={`underline-tab ${detailTab === 'summary' ? 'active' : ''}`}
                    onClick={() => setDetailTab('summary')}
                  >
                    Summary
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTab === 'discussions'}
                    className={`underline-tab ${detailTab === 'discussions' ? 'active' : ''}`}
                    onClick={() => setDetailTab('discussions')}
                  >
                    Discussions
                    {unresolvedCount > 0 ? <span className="tab-count tab-count-warn">{unresolvedCount}</span> : null}
                    {activeDetail.drafts.length > 0 ? (
                      <span className="tab-count tab-count-info">{activeDetail.drafts.length} draft</span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTab === 'code'}
                    className={`underline-tab ${detailTab === 'code' ? 'active' : ''}`}
                    onClick={() => setDetailTab('code')}
                  >
                    Code
                    {activeDiff ? <span className="tab-count">{activeDiff.length}</span> : null}
                  </button>
                </div>

                <div className="agent-actions">
                  {activeDetail.pipeline?.status ? (
                    <button
                      type="button"
                      className="pipeline-link-btn"
                      title="Jump to pipeline jobs in Summary"
                      onClick={() => {
                        setDetailTab('summary')
                        requestAnimationFrame(() => {
                          document.getElementById('summary-pipeline')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                        })
                      }}
                    >
                      <PipelineGlyph status={activeDetail.pipeline.status} withLabel />
                    </button>
                  ) : null}

                  {handoffButtons.length > 0 || caps.canUpdateContext ? (
                    <>
                      {activeDetail.pipeline?.status ? <span className="bar-divider" /> : null}
                      {handoffButtons.map((btn) => (
                        <button
                          key={btn.kind}
                          type="button"
                          className={btn.variant === 'danger' ? 'btn btn-xs btn-danger' : 'btn btn-xs'}
                          disabled={handoffBusy}
                          aria-label={btn.ariaLabel}
                          title={btn.title}
                          onClick={() => void handoffToAgent(btn.kind)}
                        >
                          {copiedHandoffKind === btn.kind ? (
                            <CheckIcon size={12} />
                          ) : btn.icon === 'copy' ? (
                            <CopyIcon />
                          ) : btn.icon === 'sparkle' ? (
                            <SparkleIcon />
                          ) : null}
                          <span>{btn.label}</span>
                        </button>
                      ))}
                      {caps.canUpdateContext ? (
                        <button
                          type="button"
                          className={`btn btn-xs ${mrAttached ? 'btn-active' : 'btn-ghost'}`}
                          disabled={handoffBusy}
                          title={
                            mrAttached
                              ? 'Remove this MR overview from pending chat context'
                              : "Attach this MR's summary to your next chat message without sending"
                          }
                          onClick={() => void handoffToAgent('attach')}
                        >
                          {mrAttached ? <CheckIcon size={11} /> : null}
                          <span>{mrAttached ? 'Attached' : 'Attach'}</span>
                        </button>
                      ) : null}
                      {caps.canUpdateContext && attachedItems.length > 0 ? (
                        <div className="in-chat-chip" title={attachedItems.map((i) => i.label).join(', ')}>
                          <span className="in-chat-chip-label">In chat ({attachedItems.length})</span>
                          <button
                            type="button"
                            className="in-chat-chip-clear"
                            disabled={handoffBusy}
                            aria-label="Clear chat context"
                            title="Clear attached chat context"
                            onClick={() => void handleClearChatContext()}
                          >
                            <CloseIcon size={11} />
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </div>

              {/* Active Detail Tab */}
              {detailTab === 'summary' ? (
                <SummaryTab
                  key={activeTab.id}
                  detail={activeDetail}
                  busy={actionBusy}
                  handoffBusy={handoffBusy}
                  fixingKey={fixingKey}
                  copiedItemKey={copiedItemKey}
                  handoffMode={handoffMode}
                  canUpdateContext={caps.canUpdateContext}
                  attachedIds={attachedIds}
                  onCopyText={copyWithToast}
                  onOpenLink={(url) => void bridge?.openLink(url)}
                  onRunAction={runAction}
                  onLoadJobLog={loadJobLog}
                  onFixJob={handleFixJob}
                  onAddJobToChat={handleAddJobToChat}
                />
              ) : detailTab === 'discussions' ? (
                <DiscussionsTab
                  key={activeTab.id}
                  detail={activeDetail}
                  busy={actionBusy}
                  handoffBusy={handoffBusy}
                  fixingKey={fixingKey}
                  copiedItemKey={copiedItemKey}
                  handoffMode={handoffMode}
                  canUpdateContext={caps.canUpdateContext}
                  attachedIds={attachedIds}
                  onOpenLink={(url) => void bridge?.openLink(url)}
                  onJumpToFile={(path) => {
                    setDetailTab('code')
                    setJumpTarget((prev) => ({ path, seq: (prev?.seq ?? 0) + 1 }))
                  }}
                  onRunAction={runAction}
                  onFixDiscussion={handleFixDiscussion}
                  onAddDiscussionToChat={handleAddDiscussionToChat}
                />
              ) : (
                <CodeDiffTab
                  key={activeTab.id}
                  detail={activeDetail}
                  files={activeDiff}
                  loading={diffLoading}
                  narrow={narrow}
                  diffMode={diffMode}
                  showFileIndex={showFileIndex}
                  viewedPaths={activeViewedPaths}
                  busy={actionBusy}
                  handoffBusy={handoffBusy}
                  fixingKey={fixingKey}
                  copiedItemKey={copiedItemKey}
                  handoffMode={handoffMode}
                  canUpdateContext={caps.canUpdateContext}
                  attachedIds={attachedIds}
                  jumpTarget={jumpTarget}
                  onChangeDiffMode={(mode) => {
                    setDiffMode(mode)
                    persistPrefs({ diffMode: mode })
                  }}
                  onToggleFileIndex={() => {
                    const next = !showFileIndex
                    setShowFileIndex(next)
                    persistPrefs({ showFileIndex: next })
                  }}
                  onSetFileViewed={handleSetFileViewed}
                  onCopyText={copyWithToast}
                  onOpenLink={(url) => void bridge?.openLink(url)}
                  onRunAction={runAction}
                  onFixDiscussion={handleFixDiscussion}
                  onAddDiscussionToChat={handleAddDiscussionToChat}
                  onAddLineToChat={handleAddLineToChat}
                />
              )}
            </>
          )}
        </main>
      ) : null}

      {/* Guarded Merge Modal (native <dialog>) */}
      {mergeModalOpen && activeDetail ? (
        <MergeModal
          detail={activeDetail}
          busy={actionBusy}
          onClose={() => setMergeModalOpen(false)}
          onConfirm={(opts) => {
            void runAction('merge', { sha: activeDetail.sha, ...opts }).then(() => setMergeModalOpen(false))
          }}
        />
      ) : null}

      {/* Toast Stack */}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="toast"
            style={{
              borderColor:
                t.tone === 'success'
                  ? 'var(--fg-success)'
                  : t.tone === 'error'
                    ? 'var(--fg-danger)'
                    : t.tone === 'warning'
                      ? 'var(--fg-warning)'
                      : undefined,
            }}
          >
            <div style={{ fontWeight: 500 }}>{t.title}</div>
            {t.detail ? <div style={{ color: 'var(--fg-secondary)', marginTop: 2, fontSize: 'var(--text-xs)' }}>{t.detail}</div> : null}
          </div>
        ))}
      </div>
    </div>
  )
}
