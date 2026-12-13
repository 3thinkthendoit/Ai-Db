import type { AppMode } from '../types'

/** Top-nav / settings pages allowed for a session role (web) or the desktop build. */
export function navPagesForRole(role: string, desktop = false): AppMode[] {
  // Desktop has no account / approval flow: local workbench, connections, LLM settings.
  if (desktop) return ['query', 'connections', 'settings']
  const r = (role || 'user').toLowerCase()
  if (r === 'admin') {
    return ['query', 'dba', 'perms', 'admin', 'sys']
  }
  if (r === 'dba') {
    return ['query', 'dba', 'perms', 'admin']
  }
  // ordinary user
  return ['query', 'dba', 'permApply']
}

export function canOpenPage(role: string, page: AppMode, desktop = false): boolean {
  if (desktop) {
    // Local pages: workbench / prefs / LLM settings plus the desktop nav list.
    return page === 'work' || page === 'prefs' || page === 'settings' || navPagesForRole(role, true).includes(page)
  }
  if (page === 'work' || page === 'profile' || page === 'prefs') return true
  // legacy aliases: connections / LLM settings live under sys for admin
  if (page === 'connections' || page === 'settings') {
    return (role || '').toLowerCase() === 'admin'
  }
  return navPagesForRole(role).includes(page)
}
