import { useEffect, useId, useState, type FormEvent } from 'react'
import { formatDeviceTypeLabel, formatShortUdid, TRANSITIONAL_SIM_STATES } from '../lib/sync.ts'
import type { SimulatorDevice, SimulatorDeviceType } from '../types.ts'
import {
  CameraIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EditIcon,
  EraseIcon,
  MonitorIcon,
  PinIcon,
  PlayIcon,
  StopIcon,
  TrashIcon,
} from './Icons.tsx'

export type DeviceConfirmAction = 'erase' | 'delete' | null

type DeviceRowProps = {
  device: SimulatorDevice
  deviceTypes: readonly SimulatorDeviceType[]
  isPinned: boolean
  hostSupported: boolean
  busy: boolean
  screenshotBusy: boolean
  onTogglePin: (udid: string) => void
  onStart: (device: SimulatorDevice) => void
  onStop: (device: SimulatorDevice) => void
  onOpenGui: (device: SimulatorDevice) => void
  onScreenshot: (device: SimulatorDevice) => void
  onErase: (device: SimulatorDevice) => Promise<boolean>
  onDelete: (device: SimulatorDevice, force: boolean) => Promise<boolean>
  onRename: (device: SimulatorDevice, newName: string) => Promise<boolean>
  onCopyError?: (message: string) => void
}

function stateBadgeTone(device: SimulatorDevice): 'booted' | 'transitional' | 'shutdown' | 'unavailable' {
  if (!device.isAvailable) return 'unavailable'
  if (device.state === 'Booted') return 'booted'
  if (TRANSITIONAL_SIM_STATES.has(device.state)) return 'transitional'
  return 'shutdown'
}

export function DeviceRow({
  device,
  deviceTypes,
  isPinned,
  hostSupported,
  busy,
  screenshotBusy,
  onTogglePin,
  onStart,
  onStop,
  onOpenGui,
  onScreenshot,
  onErase,
  onDelete,
  onRename,
  onCopyError,
}: DeviceRowProps) {
  const [confirmAction, setConfirmAction] = useState<DeviceConfirmAction>(null)
  const [renaming, setRenaming] = useState(false)
  const [draftName, setDraftName] = useState(device.name)
  const [renameError, setRenameError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const renameInputId = useId()
  const renameErrId = useId()

  useEffect(() => {
    setConfirmAction(null)
    setRenaming(false)
    setDraftName(device.name)
    setRenameError(null)
  }, [device.udid, device.state, device.name])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  const tone = stateBadgeTone(device)
  const isBooted = device.state === 'Booted'
  const isBooting = device.state === 'Booting'
  const isShutdown = device.state === 'Shutdown'
  const isTransitional = TRANSITIONAL_SIM_STATES.has(device.state)
  const canBoot = hostSupported && device.isAvailable && isShutdown && !busy
  const canStop = hostSupported && (isBooted || isBooting) && !busy
  const canOpenGui = hostSupported && device.isAvailable && !busy
  const canScreenshot = hostSupported && device.isAvailable && isBooted && !busy && !screenshotBusy
  const canErase = hostSupported && device.isAvailable && isShutdown && !busy
  const canRename = hostSupported && device.isAvailable && !isTransitional && !busy
  const canDelete = hostSupported && !busy
  const forceDelete = isBooted || isBooting

  const deviceTypeLabel = formatDeviceTypeLabel(device.deviceTypeIdentifier, deviceTypes)

  const handleCopyUdid = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(device.udid)
        setCopied(true)
        return
      }
      onCopyError?.('Clipboard API is unavailable in this host pane.')
    } catch {
      onCopyError?.('Could not copy simulator UDID to clipboard.')
    }
  }

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = draftName.trim()
    if (!trimmed) {
      setRenameError('Enter a new simulator name.')
      return
    }
    if (trimmed === device.name) {
      setRenaming(false)
      setRenameError(null)
      return
    }
    setRenameError(null)
    const ok = await onRename(device, trimmed)
    if (ok) {
      setRenaming(false)
    }
  }

  const handleConfirm = async () => {
    if (confirmAction === 'erase') {
      await onErase(device)
      setConfirmAction(null)
    } else if (confirmAction === 'delete') {
      await onDelete(device, forceDelete)
      setConfirmAction(null)
    }
  }

  return (
    <li className={`device-row ${busy ? 'is-busy' : ''} ${!device.isAvailable ? 'is-unavailable' : ''}`}>
      <div className="device-row-top">
        <div className="device-identity">
          <span className={`state-pill state-${tone}`}>
            <span className={`state-dot ${tone === 'transitional' ? 'pulse' : ''}`} aria-hidden="true" />
            <span>{device.state}</span>
          </span>
          {!device.isAvailable && (
            <span className="state-pill state-unavailable">Unavailable</span>
          )}
          <span className="device-name" title={device.name}>
            {device.name}
          </span>
        </div>

        <div className="device-meta-right">
          <span className="runtime-chip" title={device.runtimeIdentifier}>
            {device.runtimeName || device.runtimeIdentifier}
          </span>
          <button
            type="button"
            className={`btn btn-icon btn-ghost ${isPinned ? 'is-pinned' : ''}`}
            aria-pressed={isPinned}
            aria-label={isPinned ? `Unpin ${device.name}` : `Pin ${device.name}`}
            onClick={() => onTogglePin(device.udid)}
          >
            <PinIcon size={14} filled={isPinned} />
          </button>
        </div>
      </div>

      <div className="device-row-sub">
        <span className="device-type-text" title={device.deviceTypeIdentifier}>
          {deviceTypeLabel}
        </span>
        <span className="meta-sep" aria-hidden="true">·</span>
        <button
          type="button"
          className="udid-copy-btn mono"
          aria-label={copied ? `Copied UDID for ${device.name}` : `Copy UDID ${device.udid} for ${device.name}`}
          onClick={() => void handleCopyUdid()}
        >
          <span>{formatShortUdid(device.udid)}</span>
          {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
        </button>
        {!device.isAvailable && device.availabilityError && (
          <>
            <span className="meta-sep" aria-hidden="true">·</span>
            <span className="availability-error" title={device.availabilityError}>
              {device.availabilityError}
            </span>
          </>
        )}
      </div>

      {renaming && (
        <form className="inline-rename-form" onSubmit={(e) => void handleRenameSubmit(e)} noValidate>
          <label htmlFor={renameInputId} className="visually-hidden">
            New name for {device.name}
          </label>
          <input
            id={renameInputId}
            type="text"
            className="input-sm"
            value={draftName}
            autoFocus
            disabled={busy}
            aria-invalid={renameError ? 'true' : undefined}
            aria-describedby={renameError ? renameErrId : undefined}
            onChange={(e) => {
              setDraftName(e.target.value)
              if (renameError) setRenameError(null)
            }}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>
            Save
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            aria-label={`Cancel renaming ${device.name}`}
            onClick={() => {
              setRenaming(false)
              setDraftName(device.name)
              setRenameError(null)
            }}
          >
            <CloseIcon size={13} />
          </button>
          {renameError && (
            <span id={renameErrId} className="inline-error" role="alert">
              {renameError}
            </span>
          )}
        </form>
      )}

      <div className="device-actions">
        {isShutdown && (
          <button
            type="button"
            className="btn btn-sm btn-primary-soft"
            disabled={!canBoot}
            aria-label={`Boot ${device.name}`}
            onClick={() => onStart(device)}
          >
            <PlayIcon size={13} />
            <span>Boot</span>
          </button>
        )}

        {(isBooted || isBooting) && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canStop}
            aria-label={`Stop ${device.name}`}
            onClick={() => onStop(device)}
          >
            <StopIcon size={12} />
            <span>Stop</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-sm"
          disabled={!canOpenGui}
          aria-label={`Open Simulator GUI for ${device.name}`}
          onClick={() => onOpenGui(device)}
        >
          <MonitorIcon size={13} />
          <span>GUI</span>
        </button>

        {isBooted && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canScreenshot}
            aria-label={`Capture screenshot of ${device.name}`}
            onClick={() => onScreenshot(device)}
          >
            <CameraIcon size={13} />
            <span>{screenshotBusy ? 'Capturing…' : 'Screenshot'}</span>
          </button>
        )}

        {!renaming && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!canRename}
            aria-label={`Rename ${device.name}`}
            onClick={() => {
              setConfirmAction(null)
              setDraftName(device.name)
              setRenameError(null)
              setRenaming(true)
            }}
          >
            <EditIcon size={13} />
            <span className="btn-label-hide-narrow">Rename</span>
          </button>
        )}

        {isShutdown && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={!canErase}
            aria-label={`Erase ${device.name}`}
            onClick={() => setConfirmAction(confirmAction === 'erase' ? null : 'erase')}
          >
            <EraseIcon size={13} />
            <span className="btn-label-hide-narrow">Erase</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-sm btn-ghost btn-danger-text"
          disabled={!canDelete}
          aria-label={`Delete ${device.name}`}
          onClick={() => setConfirmAction(confirmAction === 'delete' ? null : 'delete')}
        >
          <TrashIcon size={13} />
          <span className="btn-label-hide-narrow">Delete</span>
        </button>
      </div>

      {confirmAction !== null && (
        <div className="inline-confirm" role="region" aria-label={`Confirm ${confirmAction} for ${device.name}`}>
          <span className="inline-confirm-text">
            {confirmAction === 'erase'
              ? `Erase all contents and settings on "${device.name}"?`
              : forceDelete
                ? `Stop and permanently delete running simulator "${device.name}"?`
                : `Permanently delete "${device.name}"?`}
          </span>
          <div className="inline-confirm-buttons">
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy}
              onClick={() => void handleConfirm()}
            >
              {confirmAction === 'erase'
                ? 'Confirm Erase'
                : forceDelete
                  ? 'Stop & Delete'
                  : 'Confirm Delete'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => setConfirmAction(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  )
}
