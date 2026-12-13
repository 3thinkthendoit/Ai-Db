import { isDesktop } from './lib/api'

export type UiEdition = 'agent' | 'dbtool'

const KEY = 'aidb.uiEdition'
/** Bump once to migrate existing browsers onto DB-tool as the product default. */
const MIGRATE_KEY = 'aidb.uiEdition.migrateDbtool1'

export function getUiEdition(): UiEdition {
  try {
    ensureDbtoolDefault()
    const v = localStorage.getItem(KEY)
    if (v === 'agent' || v === 'dbtool') return v
    return isDesktop() ? 'agent' : 'dbtool'
  } catch {
    return isDesktop() ? 'agent' : 'dbtool'
  }
}

/** First-run / one-shot migrate: web defaults to dbtool; desktop keeps the agent
 *  layout — dbtool on desktop has neither task sidebar nor top nav (no entries). */
export function ensureDbtoolDefault() {
  try {
    const fallback: UiEdition = isDesktop() ? 'agent' : 'dbtool'
    if (!localStorage.getItem(MIGRATE_KEY)) {
      localStorage.setItem(MIGRATE_KEY, '1')
      localStorage.setItem(KEY, fallback)
    } else if (!localStorage.getItem(KEY)) {
      localStorage.setItem(KEY, fallback)
    }
  } catch {
    /* ignore */
  }
}

export function setUiEdition(v: UiEdition) {
  try {
    localStorage.setItem(KEY, v)
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent('aidb-ui-edition', { detail: v }))
}
