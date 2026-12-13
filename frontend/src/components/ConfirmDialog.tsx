import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { BodyPortal } from '../lib/portal'

/**
 * In-app confirmation dialog replacing window.confirm. The desktop Wails
 * macOS webview implements no native JS confirm/alert panel, so window.confirm
 * silently returns false there and must not gate any flow. confirm(message)
 * resolves true on 确认, false on cancel / overlay click / Escape.
 */
export function useConfirm() {
  const { t } = useI18n()
  const [message, setMessage] = useState<string | null>(null)
  const resolver = useRef<((ok: boolean) => void) | null>(null)

  const settle = useCallback((ok: boolean) => {
    resolver.current?.(ok)
    resolver.current = null
    setMessage(null)
  }, [])

  const confirm = useCallback((msg: string) => {
    // A second request supersedes any still-pending one (resolve it false).
    resolver.current?.(false)
    setMessage(msg)
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve
    })
  }, [])

  useEffect(() => {
    if (message === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') settle(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [message, settle])

  const confirmNode =
    message === null ? null : (
      <BodyPortal>
        <div className="overlay" onClick={() => settle(false)}>
          <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('confirm.title')}</h3>
            </div>
            <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{message}</p>
            <div className="modal-actions">
              <button type="button" className="sm" onClick={() => settle(false)}>
                {t('confirm.cancel')}
              </button>
              <button type="button" className="sm primary" onClick={() => settle(true)}>
                {t('confirm.ok')}
              </button>
            </div>
          </div>
        </div>
      </BodyPortal>
    )

  return { confirm, confirmNode }
}