import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  compatibleRuntimesForDeviceType,
  resolveCreateDeviceTypeSelection,
  selectDefaultCompatibleRuntime,
  sortDeviceTypes,
  validateCreateInput,
} from '../lib/sync.ts'
import type { CreateSimulatorInput, SimulatorDeviceType, SimulatorRuntime } from '../types.ts'
import { CloseIcon } from './Icons.tsx'

type CreateModalProps = {
  open: boolean
  deviceTypes: readonly SimulatorDeviceType[]
  runtimes: readonly SimulatorRuntime[]
  defaultRuntime?: string
  busy: boolean
  serverError: string | null
  onClearServerError: () => void
  onSubmit: (input: CreateSimulatorInput, meta?: { explicitRuntime: boolean }) => Promise<void>
  onClose: () => void
}

export function CreateModal({
  open,
  deviceTypes,
  runtimes,
  defaultRuntime,
  busy,
  serverError,
  onClearServerError,
  onSubmit,
  onClose,
}: CreateModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const deviceTypeSelectRef = useRef<HTMLSelectElement | null>(null)
  const wasOpenRef = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const busyRef = useRef(busy)
  busyRef.current = busy

  const titleId = useId()
  const nameId = useId()
  const nameHelpId = useId()
  const nameErrId = useId()
  const dtId = useId()
  const dtErrId = useId()
  const rtId = useId()
  const rtHelpId = useId()
  const dupId = useId()

  const sortedDeviceTypes = useMemo(() => sortDeviceTypes(deviceTypes, runtimes), [deviceTypes, runtimes])

  const [name, setName] = useState('')
  const [selectedDeviceType, setSelectedDeviceType] = useState('')
  const [selectedRuntime, setSelectedRuntime] = useState('')
  const [allowDuplicateName, setAllowDuplicateName] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; deviceType?: string }>({})

  const activeDeviceTypeObj = useMemo(
    () => sortedDeviceTypes.find((dt) => dt.identifier === selectedDeviceType),
    [sortedDeviceTypes, selectedDeviceType],
  )

  const compatibleRuntimes = useMemo(
    () => compatibleRuntimesForDeviceType(activeDeviceTypeObj, runtimes, true),
    [activeDeviceTypeObj, runtimes],
  )

  const recommendedRuntime = useMemo(
    () => selectDefaultCompatibleRuntime(runtimes, activeDeviceTypeObj, defaultRuntime),
    [runtimes, activeDeviceTypeObj, defaultRuntime],
  )

  // Reset form fields only when modal opens; backfill deviceType if list loads/changes while open
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      const firstDt = sortedDeviceTypes[0]?.identifier ?? ''
      setName('')
      setSelectedDeviceType(firstDt)
      setSelectedRuntime('')
      setAllowDuplicateName(false)
      setFieldErrors({})
      return
    }
    if (sortedDeviceTypes.length > 0) {
      setSelectedDeviceType((prev) => resolveCreateDeviceTypeSelection(prev, sortedDeviceTypes))
    }
  }, [open, sortedDeviceTypes])

  // Ensure selectedRuntime stays compatible if deviceType changes
  useEffect(() => {
    if (!selectedRuntime) return
    const stillCompatible = compatibleRuntimes.some((r) => r.identifier === selectedRuntime)
    if (!stillCompatible) {
      setSelectedRuntime('')
    }
  }, [compatibleRuntimes, selectedRuntime])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        dialog.showModal()
        nameInputRef.current?.focus()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const handleClose = () => {
      dialog.returnValue = ''
      onCloseRef.current()
    }
    const handleCancel = (e: Event) => {
      if (busyRef.current) {
        e.preventDefault()
      }
    }

    dialog.addEventListener('close', handleClose)
    dialog.addEventListener('cancel', handleCancel)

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
      if (pressedOutside && isOutside(e) && dialog.open && !busyRef.current) {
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
      dialog.removeEventListener('cancel', handleCancel)
      if (!supportsClosedBy) {
        dialog.removeEventListener('pointerdown', onPointerDown)
        dialog.removeEventListener('pointerup', onPointerUp)
      }
    }
  }, [])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const check = validateCreateInput({ name, deviceType: selectedDeviceType })
    if (!check.valid) {
      setFieldErrors({ [check.field]: check.message })
      if (check.field === 'name') {
        nameInputRef.current?.focus()
      } else {
        deviceTypeSelectRef.current?.focus()
      }
      return
    }

    setFieldErrors({})
    const effectiveRuntime = selectedRuntime || recommendedRuntime?.identifier || ''
    await onSubmit(
      {
        name: check.normalized.name,
        deviceType: check.normalized.deviceType,
        ...(effectiveRuntime ? { runtime: effectiveRuntime } : {}),
        ...(allowDuplicateName ? { allowDuplicateName: true } : {}),
      },
      { explicitRuntime: Boolean(selectedRuntime) },
    )
  }

  const nameDescribedBy = [nameHelpId, fieldErrors.name ? nameErrId : ''].filter(Boolean).join(' ')

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog"
      aria-labelledby={titleId}
      closedby={busy ? 'none' : 'any'}
    >
      {open ? (
        <>
          <div className="dialog-header">
            <h1 id={titleId} className="dialog-title">
              Create Simulator
            </h1>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              aria-label="Close create simulator dialog"
              disabled={busy}
              onClick={onClose}
            >
              <CloseIcon size={15} />
            </button>
          </div>

          <form className="dialog-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            <div className="dialog-body">
              {serverError && (
                <div className="banner banner-danger" role="alert">
                  {serverError}
                </div>
              )}

              <div className="field">
                <label htmlFor={nameId}>
                  Simulator name <span aria-hidden="true">*</span>
                </label>
                <span id={nameHelpId} className="field-hint">
                  Display name shown in Simulator.app and xcrun simctl list.
                </span>
                <input
                  ref={nameInputRef}
                  id={nameId}
                  name="name"
                  type="text"
                  required
                  disabled={busy}
                  value={name}
                  placeholder="e.g. iPhone 16 Pro (QA)"
                  aria-invalid={fieldErrors.name ? 'true' : undefined}
                  aria-describedby={nameDescribedBy}
                  onChange={(e) => {
                    setName(e.target.value)
                    if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }))
                    if (serverError) onClearServerError()
                  }}
                />
                {fieldErrors.name && (
                  <span id={nameErrId} className="field-error" role="alert">
                    {fieldErrors.name}
                  </span>
                )}
              </div>

              <div className="field">
                <label htmlFor={dtId}>
                  Device type <span aria-hidden="true">*</span>
                </label>
                <select
                  ref={deviceTypeSelectRef}
                  id={dtId}
                  name="deviceType"
                  required
                  disabled={busy || sortedDeviceTypes.length === 0}
                  value={selectedDeviceType}
                  aria-invalid={fieldErrors.deviceType ? 'true' : undefined}
                  aria-describedby={fieldErrors.deviceType ? dtErrId : undefined}
                  onChange={(e) => {
                    setSelectedDeviceType(e.target.value)
                    if (fieldErrors.deviceType) setFieldErrors((prev) => ({ ...prev, deviceType: undefined }))
                    if (serverError) onClearServerError()
                  }}
                >
                  {sortedDeviceTypes.length === 0 ? (
                    <option value="">No device types available</option>
                  ) : (
                    sortedDeviceTypes.map((dt) => (
                      <option key={dt.identifier} value={dt.identifier}>
                        {dt.name} ({dt.productFamily})
                      </option>
                    ))
                  )}
                </select>
                {fieldErrors.deviceType && (
                  <span id={dtErrId} className="field-error" role="alert">
                    {fieldErrors.deviceType}
                  </span>
                )}
              </div>

              <div className="field">
                <label htmlFor={rtId}>Runtime</label>
                <span id={rtHelpId} className="field-hint">
                  {compatibleRuntimes.length > 0
                    ? recommendedRuntime
                      ? `Auto selects ${recommendedRuntime.name} (compatible).`
                      : 'Select an installed compatible runtime.'
                    : 'No compatible available runtime was found for this device type.'}
                </span>
                <select
                  id={rtId}
                  name="runtime"
                  disabled={busy || compatibleRuntimes.length === 0}
                  value={selectedRuntime}
                  aria-describedby={rtHelpId}
                  onChange={(e) => {
                    setSelectedRuntime(e.target.value)
                    if (serverError) onClearServerError()
                  }}
                >
                  <option value="">
                    {recommendedRuntime
                      ? `Auto (${recommendedRuntime.name})`
                      : 'Auto (newest compatible runtime)'}
                  </option>
                  {compatibleRuntimes.map((rt) => (
                    <option key={rt.identifier} value={rt.identifier}>
                      {rt.name} ({rt.buildversion})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-checkbox">
                <input
                  id={dupId}
                  name="allowDuplicateName"
                  type="checkbox"
                  disabled={busy}
                  checked={allowDuplicateName}
                  onChange={(e) => {
                    setAllowDuplicateName(e.target.checked)
                    if (serverError) onClearServerError()
                  }}
                />
                <label htmlFor={dupId}>
                  Allow duplicate name in the same runtime
                </label>
              </div>
            </div>

            <div className="dialog-footer">
              <button type="button" className="btn" disabled={busy} onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || compatibleRuntimes.length === 0}>
                {busy ? 'Creating…' : 'Create Simulator'}
              </button>
            </div>
          </form>
        </>
      ) : null}
    </dialog>
  )
}
