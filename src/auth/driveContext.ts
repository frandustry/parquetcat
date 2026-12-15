/**
 * In-memory Drive launch identity. ParquetCat's Drive scopes (drive.file and
 * drive.install) do not expose a profile ID, so this can only detect a changed
 * state.userId between launches in the same tab; Google remains the authority
 * for file access.
 */
let activeDriveUserId: string | null = null

export function claimDriveUser(userId: string | null): { changed: boolean; previous: string | null } {
  const previous = activeDriveUserId
  if (userId) activeDriveUserId = userId
  return {
    changed: Boolean(previous && userId && previous !== userId),
    previous,
  }
}

export function getActiveDriveUserId(): string | null {
  return activeDriveUserId
}

export function clearDriveUser(): void {
  activeDriveUserId = null
}
