import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { formatToolCallErrorMessage, ServerBridge } from '../bridge.ts'
import {
  buildFilterPrefsPatch,
  computeNextPollInterval,
  emptyFilterState,
  filterDevices,
  groupDevices,
  hasActiveFilters,
  hasTransitionalDevices,
  planBackgroundTick,
  planFocusResume,
  shouldApplySnapshotPrefs,
  shouldClearScreenshot,
  sortRuntimesNewestFirst,
  togglePinnedUdid,
  type SyncMode,
} from '../lib/sync.ts'
import type {
  CreateSimulatorInput,
  DeviceFilterState,
  HubSnapshotOutput,
  ScreenshotPreviewState,
  SimulatorDevice,
  ToastMessage,
  ToastTone,
} from '../types.ts'
import { CreateModal } from './CreateModal.tsx'
import { DeviceRow } from './DeviceRow.tsx'
import {
  CloseIcon,
  DeviceHubIcon,
  DownloadIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  StopIcon,
  TrashIcon,
  WarningIcon,
} from './Icons.tsx'

const NARROW_BREAKPOINT = 520

export function App() {
  const [snapshot, setSnapshot] = useState<HubSnapshotOutput | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [snapshotSeq, setSnapshotSeq] = useState(0)

  const [filter, setFilter] = useState<DeviceFilterState>(emptyFilterState)
  const [pinnedUdids, setPinnedUdids] = useState<string[]>([])
  const [defaultRuntime, setDefaultRuntime] = useState<string | undefined>(undefined)

  const [autoRefresh, setAutoRefresh] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [syncMode, setSyncMode] = useState<SyncMode>('idle')
  const [busyUdids, setBusyUdids] = useState<Set<string>>(() => new Set())
  const [mutatingGlobal, setMutatingGlobal] = useState(false)
  const [confirmGlobalAction, setConfirmGlobalAction] = useState<'stop_all' | 'prune' | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const [screenshotPreview, setScreenshotPreview] = useState<ScreenshotPreviewState | null>(null)
  const [screenshotBusyUdid, setScreenshotBusyUdid] = useState<string | null>(null)
  const screenshotDialogRef = useRef<HTMLDialogElement | null>(null)
  const screenshotDoneBtnRef = useRef<HTMLButtonElement | null>(null)
  const screenshotTitleId = useId()
  const screenshotReqIdRef = useRef(0)
  const screenshotPreviewRef = useRef<ScreenshotPreviewState | null>(null)
  screenshotPreviewRef.current = screenshotPreview
  const screenshotBusyUdidRef = useRef<string | null>(null)
  screenshotBusyUdidRef.current = screenshotBusyUdid

  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const toastSeqRef = useRef(0)
  const toastTimersRef = useRef<Map<number, number>>(new Map())

  const hasHydratedPrefsRef = useRef(false)
  const prefsPersistTimerRef = useRef<number | null>(null)
  const prefsSeqRef = useRef(0)

  const snapshotInFlightRef = useRef(false)
  const snapshotPendingRef = useRef<{ silent: boolean; resetBackoff: boolean } | null>(null)
  const mutatingGlobalRef = useRef(false)
  mutatingGlobalRef.current = mutatingGlobal
  const lastSnapshotAttemptAtRef = useRef(0)
  const lastFocusSyncAtRef = useRef(0)
  const consecutiveErrorsRef = useRef(0)
  const snapshotRef = useRef<HubSnapshotOutput | null>(null)
  snapshotRef.current = snapshot
  const busyCountRef = useRef(0)
  busyCountRef.current = busyUdids.size + (createBusy ? 1 : 0)

  const pageHiddenRef = useRef(typeof document !== 'undefined' ? document.hidden : false)
  const [pageHidden, setPageHidden] = useState(pageHiddenRef.current)
  const windowFocusedRef = useRef(typeof document !== 'undefined' ? document.hasFocus() : true)
  const [windowFocused, setWindowFocused] = useState(windowFocusedRef.current)
  const autoRefreshRef = useRef(autoRefresh)
  autoRefreshRef.current = autoRefresh

  const searchInputRef = useRef<HTMLInputElement | null>(null)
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

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      toastTimersRef.current.delete(id)
    }
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const pushToast = useCallback(
    (tone: ToastTone, text: string) => {
      const id = ++toastSeqRef.current
      setToasts((prev) => [...prev.slice(-3), { id, tone, text }])
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id)
        setToasts((prev) => prev.filter((t) => t.id !== id))
      }, tone === 'danger' ? 6000 : 3800)
      toastTimersRef.current.set(id, timer)
    },
    [],
  )

  useEffect(() => {
    return () => {
      for (const timer of toastTimersRef.current.values()) {
        window.clearTimeout(timer)
      }
      toastTimersRef.current.clear()
      if (prefsPersistTimerRef.current !== null) {
        window.clearTimeout(prefsPersistTimerRef.current)
      }
    }
  }, [])

  const closeScreenshotPreview = useCallback(() => {
    screenshotReqIdRef.current += 1
    screenshotBusyUdidRef.current = null
    setScreenshotBusyUdid(null)
    screenshotPreviewRef.current = null
    setScreenshotPreview(null)
  }, [])

  const applySnapshot = useCallback(
    (next: HubSnapshotOutput, expectedPrefsSeq?: number) => {
      snapshotRef.current = next
      setSnapshot(next)
      setSnapshotSeq((n) => n + 1)
      setLoadError(null)
      if (shouldApplySnapshotPrefs(expectedPrefsSeq, prefsSeqRef.current)) {
        setPinnedUdids(next.prefs.pinnedUdids)
        setDefaultRuntime(next.prefs.defaultRuntime)
      }

      if (!hasHydratedPrefsRef.current) {
        hasHydratedPrefsRef.current = true
        setFilter({
          query: next.prefs.lastFilter.query ?? '',
          state: next.prefs.lastFilter.state ?? '',
          runtime: next.prefs.lastFilter.runtime ?? '',
          platform: '',
          availableOnly: false,
        })
      }

      if (shouldClearScreenshot(screenshotPreviewRef.current, next.devices)) {
        closeScreenshotPreview()
      }
    },
    [closeScreenshotPreview],
  )

  const { app, isConnected, error: connectError } = useApp({
    appInfo: {
      name: 'ios-device-hub',
      version: typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.0.0-dev',
    },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolresult = (result) => {
        if (result.isError) {
          const msg = (result.content ?? [])
            .filter((c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string')
            .map((c) => c.text)
            .join('\n')
          setLoadError(msg || 'Failed to load iOS Device Hub snapshot.')
          return
        }
        const sc = result.structuredContent as HubSnapshotOutput | undefined
        if (sc && Array.isArray(sc.devices) && sc.prefs) {
          if (sc.initialFilter) {
            hasHydratedPrefsRef.current = true
            setFilter({
              query: sc.initialFilter.query ?? '',
              state: sc.initialFilter.state ?? '',
              runtime: sc.initialFilter.runtime ?? '',
              platform: '',
              availableOnly: false,
            })
          }
          applySnapshot(sc)
          if (sc.initialFilter) {
            void fetchSnapshotRef.current({ silent: true })
          }
        }
      }
    },
  })

  useHostStyles(app, app?.getHostContext())

  const bridge = useMemo(() => (app ? new ServerBridge(app) : null), [app])

  const fetchSnapshot = useCallback(
    async (opts?: { silent?: boolean; resetBackoff?: boolean }) => {
      if (!bridge) return
      if (snapshotInFlightRef.current) {
        const prev = snapshotPendingRef.current
        snapshotPendingRef.current = {
          silent: (prev ? prev.silent : true) && Boolean(opts?.silent),
          resetBackoff: Boolean(prev?.resetBackoff || opts?.resetBackoff),
        }
        return
      }
      snapshotInFlightRef.current = true
      lastSnapshotAttemptAtRef.current = Date.now()
      if (opts?.resetBackoff) {
        consecutiveErrorsRef.current = 0
      }
      const startPrefsSeq = prefsSeqRef.current
      if (!opts?.silent) setRefreshing(true)
      try {
        const res = await bridge.getSnapshot({})
        if (res.ok && res.data) {
          consecutiveErrorsRef.current = 0
          applySnapshot(res.data, startPrefsSeq)
        } else {
          consecutiveErrorsRef.current += 1
          const current = snapshotRef.current
          const nextPoll = computeNextPollInterval({
            autoRefresh: autoRefreshRef.current,
            hidden: pageHiddenRef.current || (typeof document !== 'undefined' ? document.hidden : false),
            focused: windowFocusedRef.current,
            hostSupported: current?.hostSupported ?? true,
            devices: current?.devices ?? [],
            pendingActions: busyCountRef.current,
            consecutiveErrors: consecutiveErrorsRef.current,
          })
          setSyncMode(nextPoll.mode)
          const errMsg = formatToolCallErrorMessage(res)
          if (!opts?.silent || !snapshotRef.current) {
            setLoadError(errMsg)
          }
          if (!opts?.silent) {
            pushToast('danger', errMsg)
          }
        }
      } finally {
        snapshotInFlightRef.current = false
        if (!opts?.silent) setRefreshing(false)
        const pending = snapshotPendingRef.current
        snapshotPendingRef.current = null
        if (pending) {
          void fetchSnapshotRef.current(pending)
        }
      }
    },
    [applySnapshot, bridge, pushToast],
  )

  const fetchSnapshotRef = useRef(fetchSnapshot)
  fetchSnapshotRef.current = fetchSnapshot

  // Initial snapshot load once connected (if ontoolresult did not already deliver it)
  useEffect(() => {
    if (!isConnected || !bridge) return
    if (!snapshotRef.current) {
      void fetchSnapshot({ silent: false })
    }
  }, [isConnected, bridge, fetchSnapshot])

  // Adaptive background polling (paused when hidden, unsupported, or paused by user)
  const hostSupported = snapshot?.hostSupported ?? true
  const currentDevices = snapshot?.devices ?? []
  const isLivePolling = useMemo(
    () => busyUdids.size > 0 || createBusy || hasTransitionalDevices(currentDevices),
    [busyUdids.size, createBusy, currentDevices],
  )

  useEffect(() => {
    const tick = () => {
      const now = Date.now()
      const current = snapshotRef.current
      const plan = planBackgroundTick(
        {
          autoRefresh: autoRefreshRef.current,
          hidden: pageHiddenRef.current || (typeof document !== 'undefined' ? document.hidden : false),
          focused: windowFocusedRef.current,
          hostSupported: current?.hostSupported ?? true,
          snapshotInFlight: snapshotInFlightRef.current,
          mutatingGlobal: mutatingGlobalRef.current,
          lastSnapshotAttemptAt: lastSnapshotAttemptAtRef.current,
          consecutiveErrors: consecutiveErrorsRef.current,
          devices: current?.devices ?? [],
          pendingActions: busyCountRef.current,
        },
        now,
      )
      setSyncMode(plan.mode)
      if (plan.runSnapshot) {
        void fetchSnapshotRef.current({ silent: true })
      }
    }

    tick()
    if (!isConnected || !autoRefresh || pageHidden || !hostSupported) return
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [isConnected, autoRefresh, pageHidden, windowFocused, hostSupported, isLivePolling, snapshotSeq])

  // Visibility, focus, pageshow, online & hostcontextchanged recovery
  useEffect(() => {
    if (!isConnected) return

    const triggerResume = () => {
      const hidden = typeof document !== 'undefined' ? document.hidden : false
      pageHiddenRef.current = hidden
      setPageHidden(hidden)
      const now = Date.now()
      const plan = planFocusResume(
        {
          hidden,
          autoRefresh: autoRefreshRef.current,
          hostSupported: snapshotRef.current?.hostSupported ?? true,
          snapshotInFlight: snapshotInFlightRef.current,
          lastFocusSyncAt: lastFocusSyncAtRef.current,
        },
        now,
      )
      if (!plan.shouldSync) return
      lastFocusSyncAtRef.current = now
      consecutiveErrorsRef.current = 0
      void fetchSnapshotRef.current({ silent: true, resetBackoff: true })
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
    const onPageShow = () => triggerResume()
    const onOnline = () => triggerResume()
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
  }, [app, isConnected])

  // Keyboard shortcut `/` to focus search when not inside an input/dialog
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (!target) return
      const tag = target.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return
      if (createOpen || screenshotPreview) return
      e.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [createOpen, screenshotPreview])

  // Native <dialog> lifecycle for Screenshot Preview
  useEffect(() => {
    const dialog = screenshotDialogRef.current
    if (!dialog) return
    if (screenshotPreview) {
      if (!dialog.open) {
        dialog.showModal()
        screenshotDoneBtnRef.current?.focus()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [screenshotPreview])

  useEffect(() => {
    const dialog = screenshotDialogRef.current
    if (!dialog) return

    const handleClose = () => {
      dialog.returnValue = ''
      closeScreenshotPreview()
    }
    dialog.addEventListener('close', handleClose)

    const supportsClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype
    let pressedOutside = false
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect()
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e)
    }
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close()
      }
      pressedOutside = false
    }

    if (!supportsClosedBy) {
      dialog.addEventListener('pointerdown', onPointerDown)
      dialog.addEventListener('pointerup', onPointerUp)
    }

    return () => {
      dialog.removeEventListener('close', handleClose)
      if (!supportsClosedBy) {
        dialog.removeEventListener('pointerdown', onPointerDown)
        dialog.removeEventListener('pointerup', onPointerUp)
      }
    }
  }, [closeScreenshotPreview])

  // Persist filter preferences with debounce
  const scheduleFilterPersist = useCallback(
    (nextFilter: DeviceFilterState) => {
      if (!bridge) return
      if (prefsPersistTimerRef.current !== null) {
        window.clearTimeout(prefsPersistTimerRef.current)
      }
      const seq = ++prefsSeqRef.current
      prefsPersistTimerRef.current = window.setTimeout(async () => {
        prefsPersistTimerRef.current = null
        const res = await bridge.updatePrefs({
          lastFilter: buildFilterPrefsPatch(nextFilter),
        })
        if (seq === prefsSeqRef.current && res.ok && res.data) {
          setDefaultRuntime(res.data.prefs.defaultRuntime)
        }
      }, 320)
    },
    [bridge],
  )

  const updateFilter = useCallback(
    (updater: (prev: DeviceFilterState) => DeviceFilterState) => {
      setFilter((prev) => {
        const next = updater(prev)
        scheduleFilterPersist(next)
        return next
      })
    },
    [scheduleFilterPersist],
  )

  const setUdidBusy = useCallback((udid: string, active: boolean) => {
    setBusyUdids((prev) => {
      const next = new Set(prev)
      if (active) next.add(udid)
      else next.delete(udid)
      return next
    })
  }, [])

  const handleTogglePin = useCallback(
    async (udid: string) => {
      if (!bridge) return
      const previous = pinnedUdids
      const willPin = !previous.some((id) => id.toLowerCase() === udid.toLowerCase())
      const next = togglePinnedUdid(previous, udid)
      setPinnedUdids(next)
      const seq = ++prefsSeqRef.current
      const res = await bridge.updatePrefs(willPin ? { pinUdid: udid } : { unpinUdid: udid })
      if (!res.ok) {
        if (seq === prefsSeqRef.current) setPinnedUdids(previous)
        pushToast('danger', formatToolCallErrorMessage(res))
      } else if (seq === prefsSeqRef.current && res.data) {
        setPinnedUdids(res.data.prefs.pinnedUdids)
      }
    },
    [bridge, pinnedUdids, pushToast],
  )

  const handleStart = useCallback(
    async (device: SimulatorDevice) => {
      if (!bridge) return
      setUdidBusy(device.udid, true)
      try {
        const res = await bridge.startSimulator({ udid: device.udid, ignoreIfBooted: true })
        if (!res.ok) {
          pushToast('danger', formatToolCallErrorMessage(res))
        } else {
          pushToast('success', res.text || `Started ${device.name}.`)
        }
        await fetchSnapshot({ silent: true, resetBackoff: true })
      } finally {
        setUdidBusy(device.udid, false)
      }
    },
    [bridge, fetchSnapshot, pushToast, setUdidBusy],
  )

  const handleStop = useCallback(
    async (device: SimulatorDevice) => {
      if (!bridge) return
      setUdidBusy(device.udid, true)
      try {
        const res = await bridge.stopSimulator({ udid: device.udid, ignoreIfShutdown: true })
        if (!res.ok) {
          pushToast('danger', formatToolCallErrorMessage(res))
        } else {
          pushToast('info', res.text || `Stopped ${device.name}.`)
          if (screenshotPreviewRef.current?.udid === device.udid || screenshotBusyUdidRef.current === device.udid) {
            closeScreenshotPreview()
          }
        }
        await fetchSnapshot({ silent: true, resetBackoff: true })
      } finally {
        setUdidBusy(device.udid, false)
      }
    },
    [bridge, closeScreenshotPreview, fetchSnapshot, pushToast, setUdidBusy],
  )

  const handleOpenGui = useCallback(
    async (device: SimulatorDevice) => {
      if (!bridge) return
      setUdidBusy(device.udid, true)
      try {
        const res = await bridge.manageSimulator({ action: 'open_gui', udid: device.udid })
        if (!res.ok) {
          pushToast('danger', formatToolCallErrorMessage(res))
        } else {
          pushToast('info', `Opened Simulator.app for ${device.name}.`)
        }
      } finally {
        setUdidBusy(device.udid, false)
      }
    },
    [bridge, pushToast, setUdidBusy],
  )

  const handleScreenshot = useCallback(
    async (device: SimulatorDevice) => {
      if (!bridge) return
      const reqId = ++screenshotReqIdRef.current
      setScreenshotBusyUdid(device.udid)
      try {
        const res = await bridge.captureScreenshot(device.udid)
        if (reqId !== screenshotReqIdRef.current) return
        if (!res.ok || !res.data?.pngBase64) {
          pushToast('danger', formatToolCallErrorMessage(res))
          await fetchSnapshot({ silent: true })
          return
        }
        const latestDevice = snapshotRef.current?.devices.find((d) => d.udid === device.udid)
        if (latestDevice && latestDevice.state !== 'Booted') {
          setScreenshotPreview(null)
          return
        }
        setScreenshotPreview({
          udid: device.udid,
          name: res.data.device?.name ?? device.name,
          runtimeName: res.data.device?.runtimeName ?? device.runtimeName,
          mimeType: 'image/png',
          pngBase64: res.data.pngBase64,
          capturedAt: new Date().toLocaleTimeString(),
        })
      } finally {
        if (reqId === screenshotReqIdRef.current) {
          setScreenshotBusyUdid(null)
        }
      }
    },
    [bridge, fetchSnapshot, pushToast],
  )

  const handleErase = useCallback(
    async (device: SimulatorDevice): Promise<boolean> => {
      if (!bridge) return false
      setUdidBusy(device.udid, true)
      try {
        const res = await bridge.manageSimulator({ action: 'erase', udid: device.udid })
        if (!res.ok) {
          pushToast('danger', formatToolCallErrorMessage(res))
          await fetchSnapshot({ silent: true, resetBackoff: true })
          return false
        }
        if (screenshotPreviewRef.current?.udid === device.udid || screenshotBusyUdidRef.current === device.udid) {
          closeScreenshotPreview()
        }
        pushToast('success', `Erased ${device.name}.`)
        await fetchSnapshot({ silent: true, resetBackoff: true })
        return true
      } finally {
        setUdidBusy(device.udid, false)
      }
    },
    [bridge, closeScreenshotPreview, fetchSnapshot, pushToast, setUdidBusy],
  )

  const handleDelete = useCallback(
    async (device: SimulatorDevice, force: boolean): Promise<boolean> => {
      if (!bridge) return false
      setUdidBusy(device.udid, true)
      try {
        const res = await bridge.deleteSimulator({ udid: device.udid, force })
        if (!res.ok) {
          pushToast('danger', formatToolCallErrorMessage(res))
          await fetchSnapshot({ silent: true, resetBackoff: true })
          return false
        }
        if (screenshotPreviewRef.current?.udid === device.udid || screenshotBusyUdidRef.current === device.udid) {
          closeScreenshotPreview()
        }
        pushToast('info', res.text || `Deleted ${device.name}.`)
        await fetchSnapshot({ silent: true, resetBackoff: true })
        return true
      } finally {
        setUdidBusy(device.udid, false)
      }
    },
    [bridge, closeScreenshotPreview, fetchSnapshot, pushToast, setUdidBusy],
  )

  const handleRename = useCallback(
    async (device: SimulatorDevice, newName: string): Promise<boolean> => {
      if (!bridge) return false
      setUdidBusy(device.udid, true)
      try {
        const res = await bridge.manageSimulator({ action: 'rename', udid: device.udid, newName })
        if (!res.ok) {
          pushToast('danger', formatToolCallErrorMessage(res))
          await fetchSnapshot({ silent: true, resetBackoff: true })
          return false
        }
        pushToast('success', `Renamed ${device.name} to ${newName}.`)
        await fetchSnapshot({ silent: true, resetBackoff: true })
        return true
      } finally {
        setUdidBusy(device.udid, false)
      }
    },
    [bridge, fetchSnapshot, pushToast, setUdidBusy],
  )

  const handleStopAll = useCallback(async () => {
    if (!bridge) return
    setMutatingGlobal(true)
    try {
      const res = await bridge.stopSimulator({ all: true, ignoreIfShutdown: true })
      if (!res.ok) {
        pushToast('danger', formatToolCallErrorMessage(res))
      } else {
        closeScreenshotPreview()
        pushToast('info', res.text || 'Stopped all running simulators.')
      }
      setConfirmGlobalAction(null)
      await fetchSnapshot({ silent: true, resetBackoff: true })
    } finally {
      setMutatingGlobal(false)
    }
  }, [bridge, closeScreenshotPreview, fetchSnapshot, pushToast])

  const handlePruneUnavailable = useCallback(async () => {
    if (!bridge) return
    setMutatingGlobal(true)
    try {
      const res = await bridge.deleteSimulator({ unavailable: true })
      if (!res.ok) {
        pushToast('danger', formatToolCallErrorMessage(res))
      } else {
        pushToast('info', res.text || 'Removed unavailable simulators.')
      }
      setConfirmGlobalAction(null)
      await fetchSnapshot({ silent: true, resetBackoff: true })
    } finally {
      setMutatingGlobal(false)
    }
  }, [bridge, fetchSnapshot, pushToast])

  const handleCreateSubmit = useCallback(
    async (input: CreateSimulatorInput, meta?: { explicitRuntime: boolean }) => {
      if (!bridge) return
      setCreateBusy(true)
      setCreateError(null)
      try {
        const res = await bridge.createSimulator(input)
        if (!res.ok) {
          setCreateError(formatToolCallErrorMessage(res))
          return
        }
        if (meta?.explicitRuntime && input.runtime) {
          const seq = ++prefsSeqRef.current
          const prefRes = await bridge.updatePrefs({ defaultRuntime: input.runtime })
          if (seq === prefsSeqRef.current && prefRes.ok && prefRes.data) {
            setDefaultRuntime(prefRes.data.prefs.defaultRuntime)
          }
        }
        setCreateOpen(false)
        pushToast('success', res.text || `Created simulator "${input.name}".`)
        await fetchSnapshot({ silent: true, resetBackoff: true })
      } finally {
        setCreateBusy(false)
      }
    },
    [bridge, fetchSnapshot, pushToast],
  )

  const sortedRuntimes = useMemo(
    () => sortRuntimesNewestFirst(snapshot?.runtimes ?? []),
    [snapshot?.runtimes],
  )

  const filteredDevices = useMemo(
    () => filterDevices(snapshot?.devices ?? [], filter),
    [snapshot?.devices, filter],
  )

  const groupedDevices = useMemo(
    () => groupDevices(filteredDevices, pinnedUdids),
    [filteredDevices, pinnedUdids],
  )

  const counts = snapshot?.counts ?? { total: 0, booted: 0, shutdown: 0, unavailable: 0 }
  const runningCount = useMemo(
    () => (snapshot?.devices ?? []).filter((d) => d.state === 'Booted' || d.state === 'Booting').length,
    [snapshot?.devices],
  )
  const filtersActive = hasActiveFilters(filter)

  const syncStatusLabel =
    syncMode === 'unsupported'
      ? 'Read-only'
      : syncMode === 'paused'
        ? 'Paused'
        : syncMode === 'hidden'
          ? 'Hidden'
          : syncMode === 'backoff'
            ? 'Retrying'
            : syncMode === 'live'
              ? 'Live 2s'
              : 'Auto'

  return (
    <div ref={setShellNode} className={`app-shell ${narrow ? 'is-narrow' : ''}`}>
      <header className="hub-header">
        <div className="hub-title-group">
          <span className="hub-logo" aria-hidden="true">
            <DeviceHubIcon size={16} />
          </span>
          <h1 className="hub-title">iOS Device Hub</h1>
          {snapshot && (
            <span className="counts-pill tabular" aria-label={`${counts.booted} booted of ${counts.total} simulators`}>
              {counts.booted > 0 ? `${counts.booted} booted · ` : ''}
              {counts.total} total
            </span>
          )}
        </div>

        <div className="hub-header-actions">
          <button
            type="button"
            className={`btn btn-sm sync-pill ${syncMode === 'live' ? 'is-live' : ''} ${!autoRefresh ? 'is-paused' : ''}`}
            aria-pressed={autoRefresh}
            aria-label={autoRefresh ? `Auto-refresh active (${syncStatusLabel}), click to pause` : 'Auto-refresh paused, click to resume'}
            onClick={() => setAutoRefresh((v) => !v)}
          >
            <span className={`sync-dot ${syncMode === 'live' ? 'pulse' : ''}`} aria-hidden="true" />
            <span>{syncStatusLabel}</span>
          </button>

          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!isConnected || refreshing}
            aria-label="Refresh simulators"
            onClick={() => void fetchSnapshot({ silent: false, resetBackoff: true })}
          >
            <RefreshIcon size={14} spinning={refreshing} />
          </button>

          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!isConnected || !hostSupported || mutatingGlobal}
            onClick={() => {
              setCreateError(null)
              setCreateOpen(true)
            }}
          >
            <PlusIcon size={14} />
            <span>New</span>
          </button>
        </div>
      </header>

      <search className="hub-toolbar" aria-label="Filter simulators">
        <div className="search-field">
          <SearchIcon size={14} className="search-icon" />
          <label htmlFor="hub-search-input" className="visually-hidden">
            Search simulators
          </label>
          <input
            ref={searchInputRef}
            id="hub-search-input"
            type="search"
            className="search-input"
            placeholder="Search name, UDID, runtime… (/)"
            value={filter.query}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => updateFilter((prev) => ({ ...prev, query: e.target.value }))}
          />
          {filter.query && (
            <button
              type="button"
              className="btn btn-icon btn-ghost search-clear-btn"
              aria-label="Clear search query"
              onClick={() => updateFilter((prev) => ({ ...prev, query: '' }))}
            >
              <CloseIcon size={13} />
            </button>
          )}
        </div>

        <div className="filter-selects">
          <label htmlFor="hub-state-filter" className="visually-hidden">
            Filter by state
          </label>
          <select
            id="hub-state-filter"
            className="select-sm"
            value={filter.state}
            onChange={(e) => updateFilter((prev) => ({ ...prev, state: e.target.value }))}
          >
            <option value="">All states</option>
            <option value="Booted">Booted</option>
            <option value="Booting">Booting</option>
            <option value="Shutting Down">Shutting Down</option>
            <option value="Shutdown">Shutdown</option>
            <option value="Creating">Creating</option>
          </select>

          <label htmlFor="hub-runtime-filter" className="visually-hidden">
            Filter by runtime
          </label>
          <select
            id="hub-runtime-filter"
            className="select-sm"
            value={filter.runtime}
            onChange={(e) => updateFilter((prev) => ({ ...prev, runtime: e.target.value }))}
          >
            <option value="">All runtimes</option>
            {sortedRuntimes.map((rt) => (
              <option key={`${rt.identifier}:${rt.buildversion}`} value={rt.identifier}>
                {rt.name}
              </option>
            ))}
          </select>

          {filtersActive && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => updateFilter(() => emptyFilterState())}
            >
              Reset
            </button>
          )}
        </div>

        {hostSupported && (runningCount > 0 || counts.unavailable > 0) && (
          <div className="toolbar-bulk-actions">
            {runningCount > 0 && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={mutatingGlobal}
                onClick={() =>
                  setConfirmGlobalAction((prev) => (prev === 'stop_all' ? null : 'stop_all'))
                }
              >
                <StopIcon size={12} />
                <span>Stop All ({runningCount})</span>
              </button>
            )}

            {counts.unavailable > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-danger-text"
                disabled={mutatingGlobal}
                onClick={() =>
                  setConfirmGlobalAction((prev) => (prev === 'prune' ? null : 'prune'))
                }
              >
                <TrashIcon size={13} />
                <span>Prune Unavailable ({counts.unavailable})</span>
              </button>
            )}
          </div>
        )}
      </search>

      {confirmGlobalAction && (
        <div className="banner banner-warning confirm-banner" role="region" aria-label="Confirm bulk action">
          <span>
            {confirmGlobalAction === 'stop_all'
              ? `Shut down all ${runningCount} running simulator(s)?`
              : `Permanently remove all ${counts.unavailable} unavailable simulator(s)?`}
          </span>
          <div className="confirm-banner-actions">
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={mutatingGlobal}
              onClick={() =>
                void (confirmGlobalAction === 'stop_all'
                  ? handleStopAll()
                  : handlePruneUnavailable())
              }
            >
              {mutatingGlobal
                ? 'Working…'
                : confirmGlobalAction === 'stop_all'
                  ? 'Confirm Stop All'
                  : 'Confirm Prune'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={mutatingGlobal}
              onClick={() => setConfirmGlobalAction(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <main className="hub-main scroller">
        {connectError && (
          <div className="banner banner-danger" role="alert">
            <WarningIcon size={15} />
            <span>Failed to connect to MCP host: {connectError.message}</span>
          </div>
        )}

        {loadError && (
          <div className="banner banner-danger" role="alert">
            <WarningIcon size={15} />
            <span>{loadError}</span>
          </div>
        )}

        {snapshot && !snapshot.hostSupported && (
          <div className="banner banner-warning" role="status">
            <WarningIcon size={15} />
            <div>
              <strong>Read-only mode:</strong>{' '}
              {snapshot.hostSupportReason ||
                'iOS Simulator management requires macOS with Xcode and xcrun simctl.'}
            </div>
          </div>
        )}

        {!snapshot && !connectError && !loadError && (
          <div className="empty-state">
            <p className="empty-title">Connecting to iOS Device Hub…</p>
            <p className="empty-subtitle">Loading simulators, runtimes, and device types.</p>
          </div>
        )}

        {snapshot && snapshot.hostSupported && snapshot.devices.length === 0 && (
          <div className="empty-state">
            <p className="empty-title">No iOS Simulators found</p>
            <p className="empty-subtitle">
              Create your first simulator to boot, inspect, and capture screenshots.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setCreateError(null)
                setCreateOpen(true)
              }}
            >
              <PlusIcon size={14} />
              <span>Create Simulator</span>
            </button>
          </div>
        )}

        {snapshot && snapshot.devices.length > 0 && groupedDevices.length === 0 && (
          <div className="empty-state">
            <p className="empty-title">No matching simulators</p>
            <p className="empty-subtitle">
              Adjust your search query or state/runtime filters to see simulators.
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => updateFilter(() => emptyFilterState())}
            >
              Reset Filters
            </button>
          </div>
        )}

        {groupedDevices.map((group) => (
          <section key={group.key} className="device-group">
            <div className="group-header">
              <h2 className="group-title">{group.label}</h2>
              <span className="group-count tabular">{group.devices.length}</span>
            </div>
            <ul role="list" className="device-list">
              {group.devices.map((device) => (
                <DeviceRow
                  key={device.udid}
                  device={device}
                  deviceTypes={snapshot?.deviceTypes ?? []}
                  isPinned={pinnedUdids.includes(device.udid)}
                  hostSupported={hostSupported}
                  busy={busyUdids.has(device.udid) || mutatingGlobal}
                  screenshotBusy={screenshotBusyUdid === device.udid}
                  onTogglePin={(udid) => void handleTogglePin(udid)}
                  onStart={(d) => void handleStart(d)}
                  onStop={(d) => void handleStop(d)}
                  onOpenGui={(d) => void handleOpenGui(d)}
                  onScreenshot={(d) => void handleScreenshot(d)}
                  onErase={handleErase}
                  onDelete={handleDelete}
                  onRename={handleRename}
                  onCopyError={(msg) => pushToast('warning', msg)}
                />
              ))}
            </ul>
          </section>
        ))}
      </main>

      <CreateModal
        open={createOpen}
        deviceTypes={snapshot?.deviceTypes ?? []}
        runtimes={snapshot?.runtimes ?? []}
        defaultRuntime={defaultRuntime}
        busy={createBusy}
        serverError={createError}
        onClearServerError={() => setCreateError(null)}
        onSubmit={handleCreateSubmit}
        onClose={() => {
          setCreateOpen(false)
        }}
      />

      <dialog
        ref={screenshotDialogRef}
        className="app-dialog screenshot-dialog"
        aria-labelledby={screenshotTitleId}
        closedby="any"
      >
        {screenshotPreview && (
          <>
            <div className="dialog-header">
              <div>
                <h1 id={screenshotTitleId} className="dialog-title">
                  {screenshotPreview.name}
                </h1>
                <div className="dialog-subtitle">
                  {screenshotPreview.runtimeName} · Captured at {screenshotPreview.capturedAt}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                aria-label="Close screenshot preview"
                onClick={closeScreenshotPreview}
              >
                <CloseIcon size={15} />
              </button>
            </div>
            <div className="dialog-body screenshot-body">
              <img
                className="screenshot-image"
                src={`data:${screenshotPreview.mimeType};base64,${screenshotPreview.pngBase64}`}
                alt={`Screenshot of ${screenshotPreview.name} simulator`}
              />
            </div>
            <div className="dialog-footer">
              <a
                className="btn"
                href={`data:${screenshotPreview.mimeType};base64,${screenshotPreview.pngBase64}`}
                download={`${screenshotPreview.name.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}-${screenshotPreview.udid.slice(0, 8)}.png`}
              >
                <DownloadIcon size={14} />
                <span>Download PNG</span>
              </a>
              <button
                type="button"
                className="btn"
                disabled={screenshotBusyUdid === screenshotPreview.udid || !hostSupported}
                onClick={() => {
                  const device = snapshot?.devices.find((d) => d.udid === screenshotPreview.udid)
                  if (device) void handleScreenshot(device)
                }}
              >
                <RefreshIcon size={14} spinning={screenshotBusyUdid === screenshotPreview.udid} />
                <span>Recapture</span>
              </button>
              <button
                ref={screenshotDoneBtnRef}
                type="button"
                className="btn btn-primary"
                onClick={closeScreenshotPreview}
              >
                Done
              </button>
            </div>
          </>
        )}
      </dialog>

      <div className="toast-stack">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.tone}`} role={toast.tone === 'danger' ? 'alert' : 'status'}>
            <span className="toast-text">{toast.text}</span>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(toast.id)}
            >
              <CloseIcon size={13} />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
