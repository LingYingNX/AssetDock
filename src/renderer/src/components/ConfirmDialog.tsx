import { useEffect, useRef } from 'react'
import { useUI } from '../store/ui'
import { Icon } from './Icons'
import { useMenuFocus } from './useMenuFocus'

/** 应用内确认框：玻璃面板跟随主题，不使用系统 window.confirm。 */
export function ConfirmDialog(): React.JSX.Element | null {
  const request = useUI((s) => s.confirmRequest)
  const resolve = useUI((s) => s.resolveConfirm)
  const cardRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  /* 焦点归还在关闭时由 useMenuFocus 统一处理；这里只把初始焦点放到「取消」上 */
  useMenuFocus(request != null, cardRef, () => resolve(false), 'dialog')

  useEffect(() => {
    if (!request) return
    const focusTimer = window.setTimeout(() => cancelRef.current?.focus(), 0)
    return () => window.clearTimeout(focusTimer)
  }, [request])

  if (!request) return null

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) resolve(false)
      }}
    >
      <div
        ref={cardRef}
        className="confirm-card glass-panel"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        /* Enter 只在焦点不在按钮上时确认；按钮上的 Enter 交给原生 click,
           否则默认聚焦的「取消」会被全局 Enter 抢成「确定」 */
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.target instanceof HTMLButtonElement) return
          event.preventDefault()
          resolve(true)
        }}
      >
        <div className="confirm-head">
          <span className={`confirm-icon${request.tone === 'danger' ? ' danger' : ''}`}>
            <Icon name={request.tone === 'danger' ? 'trash' : 'info'} />
          </span>
          <h2 id="confirm-title">{request.title}</h2>
        </div>
        <p id="confirm-message">{request.message}</p>
        <div className="confirm-actions">
          <button ref={cancelRef} type="button" className="confirm-btn" onClick={() => resolve(false)}>
            取消
          </button>
          <button
            type="button"
            className={`confirm-btn primary${request.tone === 'danger' ? ' danger' : ''}`}
            onClick={() => resolve(true)}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
