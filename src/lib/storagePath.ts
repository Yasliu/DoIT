/**
 * Returns a user-facing warning if `path` points inside a Linux GVFS virtual cloud mount
 * (such as GNOME Online Accounts Google Drive or OneDrive), where POSIX filenames are opaque
 * cloud IDs without `.md` extensions and atomic renames / file watching are unsupported.
 */
export function virtualCloudMountWarning(path: string): string | null {
  const normalized = path.trim().replace(/\\/g, "/").toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("/gvfs/google-drive:") || normalized.includes("/.gvfs/google-drive:")) {
    return "GNOME's built-in Google Drive mount is a virtual online view that exposes opaque file IDs instead of .md filenames and doesn't support atomic saves or live sync. Choose a real local synced folder (e.g. Syncthing, Insync, Dropbox, Nextcloud, or rclone bisync) instead.";
  }
  if (normalized.includes("/gvfs/onedrive:") || normalized.includes("/.gvfs/onedrive:")) {
    return "GNOME's built-in OneDrive mount is a virtual online view that doesn't support real .md filenames, atomic saves, or live sync. Choose a real local synced folder instead.";
  }
  return null;
}
