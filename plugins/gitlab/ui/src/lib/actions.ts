/**
 * Runs a GitLab write action through the dashboard's `gitlab_ui_action` bridge.
 * Resolves `true` when the write succeeded and `false` when it failed (the
 * failure toast is already shown by the runner).
 */
export type RunAction = (action: string, extra?: Record<string, unknown>) => Promise<boolean>

/**
 * Submits a composer draft and clears it only when the write succeeded, so a
 * failed GitLab write keeps the user's text for a retry.
 */
export const submitDraft = async (write: () => Promise<boolean>, clear: () => void): Promise<boolean> => {
  const ok = await write()
  if (ok) clear()
  return ok
}
