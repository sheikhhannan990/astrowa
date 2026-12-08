import { useEffect, useRef } from 'react'
import './ConfirmDialog.css'

// Small "are you sure?" box for actions that matter (marking paid, etc.).
export default function ConfirmDialog({ title, children, confirmLabel = 'Confirm', danger, busy, onConfirm, onCancel }) {
  const cancelRef = useRef(null)
  useEffect(() => {
    cancelRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])
  return (
    <div className="cd-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel() }}>
      <div className="cd-box" role="alertdialog" aria-modal="true" aria-labelledby="cd-title">
        <h3 id="cd-title">{title}</h3>
        <div className="cd-body">{children}</div>
        <div className="cd-actions">
          <button ref={cancelRef} type="button" className="op-btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className={`op-btn ${danger ? 'op-btn-danger' : 'op-btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
