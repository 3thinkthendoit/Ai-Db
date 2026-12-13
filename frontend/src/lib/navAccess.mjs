/** Mirrors navAccess.ts for node specs. */

export function navPagesForRole(role, desktop = false) {
  if (desktop) return ['query', 'connections', 'settings']
  const r = (role || 'user').toLowerCase()
  if (r === 'admin') {
    return ['query', 'dba', 'perms', 'admin', 'sys']
  }
  if (r === 'dba') {
    return ['query', 'dba', 'perms', 'admin']
  }
  return ['query', 'dba', 'permApply']
}

export function canOpenPage(role, page, desktop = false) {
  if (desktop) {
    return page === 'work' || page === 'prefs' || page === 'settings' || navPagesForRole(role, true).includes(page)
  }
  if (page === 'work' || page === 'profile' || page === 'prefs') return true
  if (page === 'connections' || page === 'settings') {
    return (role || '').toLowerCase() === 'admin'
  }
  return navPagesForRole(role).includes(page)
}
