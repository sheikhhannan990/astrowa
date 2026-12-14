import { useCallback, useEffect, useRef, useState } from 'react'
import { orderAction, createNote, uploadPaymentScreenshot, errorText } from '../utils/api'
import { supabase, signedUrl } from '../utils/supabaseClient'
import { useIsAdmin } from '../utils/staffContext'
import {
  STAGE_LABELS, FLAG_LABELS, PAYMENT_LABELS, DEFAULT_CANCEL_REASONS,
  formatPkt, phoneForDialing, deliveryDays, followupLink, WHATSAPP_TAB, formatAddressLines, money,
  FOLLOWUP_STEPS, FOLLOWUP_RESULT_LABELS, NO_RESPONSE_REASON, followupSummary,
} from '../utils/workflow'
import ConfirmDialog from './ConfirmDialog'
import FollowupTracker from './FollowupTracker'
import './OrderPanel.css'

// Warnings worth showing (the handler checks addresses himself, so there
// are no automatic address warnings any more).
const SHOWN_FLAGS = ['refused_before', 'not_on_whatsapp', 'invalid_phone', 'wrong_number', 'unreachable', 'shopify_sync_failed']
const NOTE_PRESETS = ['Will send payment', 'Asked for complete address', 'Call back later', 'Wants to cancel']

// What to do next, in one line, for the order's current state.
function nextStep(order, followup, isAdmin) {
  if (!order) return null
  const bankUnpaid = order.payment_method === 'bank' && order.payment_status !== 'paid'
  if (order.stage === 'shipped') {
    return order.booked_reply_at
      ? 'Booked, and the customer wrote since. Read the chat: if they want to cancel, press Customer cancelled (the parcel must be pulled before dispatch).'
      : 'Booked and shipped.'
  }
  if (order.pull_status === 'to_pull') return 'Cancelled after booking. Take the parcel out before the courier scans, cancel the booking in PostEx, then press Pulled.'
  if (order.archived_at && ['pending', 'confirmed'].includes(order.stage)) {
    return 'In the archive (old order). Customer still wants it? Move it back to Pending.'
  }
  if (order.stage === 'cancelled') {
    return order.cancel_review_needed
      ? 'Customer cancelled. Check it wasn\'t by mistake, ask the reason, then mark it checked.'
      : 'Cancelled.'
  }
  if (order.ready) return 'READY — book it from Shopify\'s "Ready to book" view.'
  if (bankUnpaid) {
    if (order.payment_status === 'screenshot_received') {
      return isAdmin ? 'Check the bank, then mark PAID or Not received.' : 'Screenshot sent to admin — waiting for verification.'
    }
    if (order.payment_status === 'not_received') return 'Payment not found in the bank. Tell the customer and offer COD.'
    return 'Ask the customer to send the payment (or switch to COD).'
  }
  if (order.followup_state === 'open') {
    const step = order.followup_step || 1
    return step === 3
      ? "Follow-up Day 3: last call. No answer → cancel as no response."
      : `In follow-up: ${FOLLOWUP_STEPS[step]}. Call; confirmed → done, no answer → press Didn't pick up.`
  }
  if (order.stage === 'confirmed') return 'Check the address. Complete → Mark READY. Not complete → call and update it.'
  return 'Call the customer to confirm the order and the address.'
}

export default function OrderPanel({ conversation, orders, notes, config, focusOrderId, onOrderUpdated, onClose, isMobile }) {
  const isAdmin = useIsAdmin()
  const [activeId, setActiveId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [panel, setPanel] = useState(null) // 'cancel' | 'callback' | 'address' | 'checked'
  const [noteText, setNoteText] = useState('')
  const [copied, setCopied] = useState(false)
  const [confirm, setConfirm] = useState(null) // { kind: 'paid' | 'not_received' | 'returned' | 'no_response', last? }
  const [followup, setFollowup] = useState(null)
  const [shots, setShots] = useState([])

  useEffect(() => {
    setActiveId(null)
    setPanel(null)
    setError(null)
    setNotice(null)
    setNoteText('')
  }, [conversation.id])

  const order = orders.find((o) => o.id === activeId) || orders.find((o) => o.id === focusOrderId) || orders[0] || null
  const orderId = order?.id
  const reasons = config?.cancel_reasons || DEFAULT_CANCEL_REASONS

  // Open follow-up and payment screenshots for this order.
  const loadExtras = useCallback(async () => {
    if (!orderId) { setFollowup(null); setShots([]); return }
    const [{ data: fu }, { data: ss }] = await Promise.all([
      supabase.from('followups').select('*').eq('order_id', orderId).is('done_at', null).order('due_at').limit(1),
      supabase.from('payment_screenshots').select('*').eq('order_id', orderId).order('created_at'),
    ])
    setFollowup((fu || [])[0] || null)
    setShots(ss || [])
  }, [orderId])

  useEffect(() => { loadExtras().catch(() => {}) }, [loadExtras, order?.updated_at])

  async function run(action, body = {}, { success } = {}) {
    if (!order || busy) return false
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await orderAction(order.id, action, body)
      if (res.order) onOrderUpdated?.(res.order)
      if (res.warning) setError(res.warning)
      else if (success) setNotice(success)
      setPanel(null)
      loadExtras().catch(() => {})
      return res || true
    } catch (err) {
      const data = err?.response?.data
      if (data?.order) onOrderUpdated?.(data.order)
      setError(errorText(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function addNote(text) {
    const body = (text || '').trim()
    if (!body || busy) return
    setBusy(true)
    setError(null)
    try {
      await createNote({ conversation_id: conversation.id, order_id: order?.id, body })
      setNoteText('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const address = order?.shipping_address || conversation.shipping_address || {}
  const addressLines = formatAddressLines(address)
  const flags = (order?.flags || []).filter((f) => SHOWN_FLAGS.includes(f))
  const isBank = order?.payment_method === 'bank'
  const bankUnpaid = isBank && order?.payment_status !== 'paid'
  const open = order && ['pending', 'confirmed'].includes(order.stage)
  const discount = Number(config?.bank_deposit_discount || 0)

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText([address.name, ...addressLines, conversation.phone].filter(Boolean).join('\n'))
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard blocked — nothing to do */
    }
  }

  return (
    <aside className={`order-panel ${isMobile ? 'is-mobile' : ''}`}>
      <div className="op-head">
        <div className="op-head-title">
          {order ? (
            <>
              <span className="op-number">{order.order_number}</span>
              <span className={`op-stage op-stage-${order.stage}`}>{STAGE_LABELS[order.stage]}</span>
              {order.ready && <span className="op-stage op-stage-ready">READY</span>}
            </>
          ) : <span>Order</span>}
        </div>
        {order && (
          <button
            type="button"
            className={`op-star ${(order.flags || []).includes('important') ? 'is-on' : ''}`}
            onClick={() => run('important', { value: !(order.flags || []).includes('important') })}
            disabled={busy}
            title="Mark as important — revisit this order"
          >
            {(order.flags || []).includes('important') ? '★' : '☆'}
          </button>
        )}
        {onClose && <button type="button" className="op-close" onClick={onClose} aria-label="Close">×</button>}
      </div>

      <div className="op-scroll">
        {error && (
          <div className="op-banner is-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label="Dismiss">×</button>
          </div>
        )}
        {notice && (
          <div className="op-banner is-ok" role="status">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">×</button>
          </div>
        )}

        {!order ? (
          <div className="op-empty">No order linked to this chat.</div>
        ) : (
          <>
            <div className="op-next">{nextStep(order, followup, isAdmin)}</div>

            {order.followup_state && (
              <div className={`op-fu is-${order.followup_state}`}>
                <div className="op-fu-head">
                  <strong>{order.followup_state === 'open' ? `Follow-up · ${FOLLOWUP_STEPS[order.followup_step || 1]}` : `Follow-up: ${FOLLOWUP_RESULT_LABELS[order.followup_state]}`}</strong>
                  {order.followup_started_by && <span className="op-muted">started by {order.followup_started_by}</span>}
                </div>
                <FollowupTracker order={order} />
              </div>
            )}

            {flags.length > 0 && (
              <div className="op-flags">
                {flags.map((f) => <span key={f} className={`op-flag op-flag-${f}`}>⚠ {FLAG_LABELS[f] || f}</span>)}
              </div>
            )}

            <div className="op-summary">
              <div className="op-items">{order.items_text}</div>
              <div className="op-meta">
                <strong>{money(order.total)}</strong>
                <span>· {isBank ? 'Bank deposit' : 'COD'}</span>
                <span>· {formatPkt(order.order_created_at)}</span>
              </div>
              {order.stage === 'cancelled' && order.cancel_reason && <div className="op-reason">Reason: {order.cancel_reason}</div>}
              {(order.call_attempts > 0 || followup) && (
                <div className="op-muted op-attempts">
                  {order.call_attempts > 0 && `${order.call_attempts} call${order.call_attempts === 1 ? '' : 's'}`}
                  {order.last_call_outcome && ` · last: ${(config?.call_outcomes || {})[order.last_call_outcome] || order.last_call_outcome}`}
                  {followup && ` · next: ${formatPkt(followup.due_at)}`}
                </div>
              )}
            </div>

            {/* Address */}
            <div className="op-address">
              {panel === 'address' ? (
                <AddressEditor order={order} address={address} busy={busy}
                  onCancel={() => setPanel(null)}
                  onSave={(fields) => run('edit_address', fields, { success: config?.shopify_connected ? 'Address saved in Shopify.' : 'Address saved.' })} />
              ) : (
                <>
                  {addressLines.length ? addressLines.map((l, i) => <div key={i}>{l}</div>) : <div className="op-muted">No address</div>}
                  <div className="op-address-foot">
                    <span className="op-muted">
                      {order.address_updated_by
                        ? `Updated by ${order.address_updated_by} · ${formatPkt(order.address_updated_at)}`
                        : `Delivery ${deliveryDays(order.city || address.city, config)} days`}
                    </span>
                    <span>
                      <button type="button" className="op-link" onClick={copyAddress}>{copied ? 'Copied' : 'Copy'}</button>
                      {open && <button type="button" className="op-link" onClick={() => setPanel('address')}>Edit</button>}
                    </span>
                  </div>
                </>
              )}
            </div>

            {/* Contact */}
            <div className="op-actions">
              <a className="op-btn op-btn-call" href={`tel:${phoneForDialing(conversation.phone)}`}>📞 Call</a>
              {!(order.flags || []).includes('not_on_whatsapp') && (() => {
                const wa = followupLink(conversation.phone, order, config)
                return (
                  <a className="op-btn op-btn-wa" href={wa.href} target={WHATSAPP_TAB} rel="noreferrer" title={wa.title}
                    onClick={() => {
                      if (!wa.text) return
                      navigator.clipboard?.writeText(wa.text).then(
                        () => setNotice('Message is typed in WhatsApp, and copied too: if anything looks wrong there, press Ctrl+A then Ctrl+V.'),
                        () => {},
                      )
                    }}>💬 {wa.label}</a>
                )
              })()}
            </div>

            {order.archived_at && open && (
              <section className="op-section op-box-note">
                <div><strong>In the archive</strong>
                  <span className="op-muted">{[order.archived_by, formatPkt(order.archived_at)].filter(Boolean).join(' · ')}</span></div>
                <button type="button" className="op-btn op-btn-primary" disabled={busy}
                  onClick={() => run('unarchive', {}, { success: 'Moved back to Pending.' })}>↩ Move back to Pending</button>
              </section>
            )}
            {order.stage === 'shipped' && order.booked_reply_at && (
              <section className="op-section op-box-note is-alert">
                <div><strong>Customer wrote after booking</strong>
                  <span className="op-muted">{formatPkt(order.booked_reply_at)}{order.tracking_number ? ` · ${order.tracking_number}` : ''}</span></div>
                <div className="op-outcomes">
                  <button type="button" className="op-outcome op-tone-good" disabled={busy}
                    onClick={() => run('booked_reply_done', {}, { success: 'Noted: not a cancellation. It stays booked.' })}>✓ Not a cancellation</button>
                  <button type="button" className="op-outcome op-tone-bad" disabled={busy}
                    onClick={() => setPanel('cancel')}>Customer cancelled…</button>
                </div>
              </section>
            )}
            {order.pull_status && (
              <section className={`op-section op-box-note ${order.pull_status === 'to_pull' ? 'is-alert' : ''}`}>
                <div><strong>{order.pull_status === 'to_pull' ? 'Pull before dispatch' : 'Parcel pulled'}</strong>
                  <span className="op-muted">{order.tracking_number ? `Tracking ${order.tracking_number}` : 'No tracking number'}
                    {order.pulled_by ? ` · pulled by ${order.pulled_by} · ${formatPkt(order.pulled_at)}` : ''}</span></div>
                {order.pull_status === 'to_pull' && (
                  <button type="button" className="op-btn op-btn-primary" disabled={busy}
                    onClick={() => run('pulled', {}, { success: 'Marked pulled from dispatch.' })}>✓ Pulled</button>
                )}
              </section>
            )}

            {/* Main actions for the order's state */}
            {open && !bankUnpaid && !order.ready && (
              <section className="op-section">
                <div className="op-section-head"><h4>{order.stage === 'confirmed' ? 'Confirmed' : 'Call result'}</h4></div>
                <div className="op-outcomes">
                  {order.stage === 'confirmed' ? (
                    <button type="button" className="op-btn op-btn-primary op-btn-wide" disabled={busy}
                      onClick={() => run('mark_ready', {}, { success: 'Marked READY.' })}>✓ Address OK — Mark READY</button>
                  ) : (
                    <>
                      <button type="button" className="op-btn op-btn-primary op-btn-wide" disabled={busy}
                        onClick={() => run('call', { outcome: 'confirmed_ready' }, { success: 'Confirmed and READY.' })}>✓ Confirmed + address OK → READY</button>
                      <button type="button" className="op-outcome op-tone-good" disabled={busy}
                        onClick={() => run('call', { outcome: 'confirmed' }, { success: 'Confirmed. Check the address, then mark READY.' })}>Confirmed (fix address next)</button>
                    </>
                  )}
                  <CallMissButtons order={order} busy={busy} run={run} setConfirm={setConfirm} />
                </div>
              </section>
            )}

            {open && order.ready && (
              <section className="op-section">
                <div className="op-ready-box">
                  <strong>READY in Shopify</strong>
                  {(order.ready_by || order.ready_at) && (
                    <span className="op-muted">{[order.ready_by && `by ${order.ready_by}`, order.ready_at && formatPkt(order.ready_at)].filter(Boolean).join(' · ')}</span>
                  )}
                </div>
                <div className="op-outcomes">
                  <button type="button" className="op-outcome op-tone-warn" disabled={busy}
                    onClick={() => run('unready', {}, { success: 'READY removed.' })}>Remove READY</button>
                </div>
              </section>
            )}

            {/* Bank deposit */}
            {isBank && order.stage !== 'cancelled' && (
              <section className="op-section">
                <div className="op-section-head"><h4>Bank deposit</h4>
                  <span className={`op-chip op-pay-${order.payment_status}`}>{PAYMENT_LABELS[order.payment_status] || order.payment_status}</span>
                </div>
                {bankUnpaid && discount > 0 && (
                  <div className="op-muted">Expected transfer: <strong>{money((order.total || 0) - discount)}</strong> (Rs {discount} bank discount)</div>
                )}
                {order.payment_verified_by && (
                  <div className="op-muted">Verified by {order.payment_verified_by} · {formatPkt(order.payment_verified_at)}</div>
                )}
                <Screenshots shots={shots} />
                {bankUnpaid && open && (
                  <>
                    {order.payment_status !== 'screenshot_received' && (
                      <ScreenshotUpload orderId={order.id} disabled={busy} onUploaded={(res) => {
                        if (res.order) onOrderUpdated?.(res.order)
                        setNotice('Screenshot saved — now waiting for admin. Tell the customer it will be verified within 24 hours.')
                        loadExtras().catch(() => {})
                      }} onError={setError} />
                    )}
                    {order.payment_status !== 'screenshot_received' && (
                      <div className="op-outcomes">
                        <button type="button" className="op-outcome op-tone-good" disabled={busy}
                          onClick={() => run('screenshot_in_chat', {}, { success: 'Marked “screenshot received”.' })}>Screenshot is in the chat</button>
                        <button type="button" className="op-outcome op-tone-good" disabled={busy}
                          onClick={() => run('call', { outcome: 'confirmed', note: 'Customer confirmed, will send payment' }, { success: 'Noted: customer will pay.' })}>Confirmed — will pay</button>
                        <CallMissButtons order={order} busy={busy} run={run} setConfirm={setConfirm} />
                        <button type="button" className="op-outcome" disabled={busy}
                          onClick={() => run('switch_cod', {}, { success: 'Switched to COD (full price). Now confirm it.' })}>Switch to COD</button>
                      </div>
                    )}
                    {isAdmin && (
                      <div className="op-admin-row">
                        <button type="button" className="op-btn op-btn-primary" disabled={busy} onClick={() => setConfirm({ kind: 'paid' })}>✓ Mark PAID…</button>
                        <button type="button" className="op-btn op-btn-danger" disabled={busy} onClick={() => setConfirm({ kind: 'not_received' })}>Not received</button>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            {/* Cancel / reopen / returned */}
            {(open || order.stage === 'shipped') && (
              <div className="op-actions op-actions-quiet">
                <button type="button" className="op-link op-link-danger" disabled={busy} onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')}>
                  {order.stage === 'shipped' ? 'Customer cancelled after booking…' : 'Customer cancelled…'}</button>
                {open && !order.archived_at && !order.ready && (
                  <button type="button" className="op-link" disabled={busy}
                    onClick={() => run('archive', {}, { success: 'Moved to the archive. It comes back if the customer replies.' })}>Move to archive</button>
                )}
              </div>
            )}
            {order.stage === 'cancelled' && (
              <section className="op-section">
                <div className="op-outcomes">
                  {order.cancel_review_needed && (
                    <button type="button" className="op-btn op-btn-primary" disabled={busy} onClick={() => setPanel('checked')}>Cancellation checked…</button>
                  )}
                  <button type="button" className="op-outcome op-tone-good" disabled={busy}
                    onClick={() => run('reopen', {}, { success: 'Reopened — confirm it with the customer.' })}>Customer wants it — reopen</button>
                </div>
              </section>
            )}
            {order.stage === 'shipped' && (
              <div className="op-actions">
                {order.tracking_number && (
                  <a className="op-btn" href={`https://postex.pk/tracking?cn=${encodeURIComponent(order.tracking_number)}`} target="_blank" rel="noreferrer">Track parcel</a>
                )}
                <button type="button" className="op-btn op-btn-danger" disabled={busy} onClick={() => setConfirm({ kind: 'returned' })}>Returned</button>
              </div>
            )}

            {panel === 'cancel' && (
              <div className="op-cancel">
                <span className="op-muted">{order.stage === 'shipped' ? 'Already booked: the parcel goes to “Pull before dispatch”. Why did the customer cancel?' : 'Why did the customer cancel?'}</span>
                <div className="op-chips">
                  {reasons.map((r) => (
                    <button key={r} type="button" className="op-chip-btn" disabled={busy}
                      onClick={() => run('cancel', { reason: r }, { success: `Cancelled (${r}).` })}>{r}</button>
                  ))}
                </div>
              </div>
            )}
            {panel === 'checked' && (
              <div className="op-cancel">
                <span className="op-muted">Reason the customer gave:</span>
                <div className="op-chips">
                  {reasons.map((r) => (
                    <button key={r} type="button" className="op-chip-btn" disabled={busy}
                      onClick={() => run('cancel_checked', { reason: r }, { success: 'Cancellation checked.' })}>{r}</button>
                  ))}
                  <button type="button" className="op-chip-btn" disabled={busy}
                    onClick={() => run('cancel_checked', {}, { success: 'Cancellation checked.' })}>No reason given</button>
                </div>
              </div>
            )}
          </>
        )}

        {/* Notes */}
        <section className="op-notes">
          <h4>Notes</h4>
          <div className="op-chips">
            {NOTE_PRESETS.map((p) => (
              <button key={p} type="button" className="op-chip-btn" disabled={busy} onClick={() => addNote(p)}>{p}</button>
            ))}
          </div>
          <form className="op-note-form" onSubmit={(e) => { e.preventDefault(); addNote(noteText) }}>
            <input value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder="Write a note…" />
            <button type="submit" className="op-btn op-btn-primary" disabled={busy || !noteText.trim()}>Add</button>
          </form>
          {(notes || []).length === 0 ? (
            <div className="op-muted">No notes yet.</div>
          ) : (
            <ul className="op-note-list">
              {notes.map((n) => (
                <li key={n.id}>
                  <span className="op-note-body">{n.body}</span>
                  <span className="op-note-meta">{n.author_name || '—'} · {formatPkt(n.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {orders.length > 1 && (
          <section className="op-notes">
            <h4>Other orders from this customer</h4>
            {orders.map((o) => (
              <button key={o.id} type="button" className={`op-history ${o.id === order?.id ? 'is-current' : ''}`} onClick={() => setActiveId(o.id)}>
                <span>{o.order_number}</span>
                <span className={`op-stage op-stage-${o.stage}`}>{STAGE_LABELS[o.stage]}</span>
                <span className="op-muted">{formatPkt(o.order_created_at)}</span>
              </button>
            ))}
          </section>
        )}
      </div>

      {confirm?.kind === 'paid' && order && (
        <ConfirmDialog title={`Mark ${order.order_number} as PAID?`} confirmLabel="Yes, mark paid" busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => { if (await run('mark_paid', {}, { success: 'Marked PAID and READY in Shopify.' })) setConfirm(null) }}>
          <p><strong>{order.customer_name || conversation.customer_name}</strong> · {money(order.total)}{discount > 0 && ` (expected transfer ${money((order.total || 0) - discount)})`}</p>
          <p>Only confirm after you've seen this money in the bank account. The order will be marked <strong>paid in Shopify</strong>, get the <strong>READY</strong> tag, and ship with <strong>COD Rs 0</strong>.</p>
          {addressLines.length > 0 && <p>Address: {addressLines.join(', ')}</p>}
        </ConfirmDialog>
      )}
      {confirm?.kind === 'not_received' && order && (
        <ConfirmDialog title="Payment not received?" confirmLabel="Not received" danger busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => { if (await run('payment_not_received', {}, { success: 'Sent back to the handler.' })) setConfirm(null) }}>
          <p>{order.order_number} goes back to the handler's Bank list to tell the customer and offer COD.</p>
        </ConfirmDialog>
      )}
      {confirm?.kind === 'no_response' && order && (
        <ConfirmDialog title={`Cancel ${order.order_number}: no response?`} confirmLabel="Yes, cancel" danger busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            if (await run('cancel_no_response', confirm.last ? {} : { force: true }, { success: 'Cancelled: no response after all follow-ups.' })) setConfirm(null)
          }}>
          {confirm.last
            ? <p>That was the last follow-up call. The order will be cancelled as “{NO_RESPONSE_REASON}”.</p>
            : <p>Follow-ups aren't finished yet{order.followup_state === 'open' ? ` (it's on ${FOLLOWUP_STEPS[order.followup_step || 1]})` : ''}. Normally: Day 1 two calls + WhatsApp message, Day 2 one call, Day 3 last call. Cancel anyway?</p>}
          <p className="op-muted">{followupSummary(order)}</p>
        </ConfirmDialog>
      )}
      {confirm?.kind === 'returned' && order && (
        <ConfirmDialog title={`Mark ${order.order_number} as returned?`} confirmLabel="Mark returned" danger busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => { if (await run('returned')) setConfirm(null) }}>
          <p>The customer refused it or it came back. Their next order will be flagged "Refused before".</p>
        </ConfirmDialog>
      )}
    </aside>
  )
}

function CallMissButtons({ order, busy, run, setConfirm }) {
  const inFollowup = order.followup_state === 'open'
  const notOnWhatsapp = (order.flags || []).includes('not_on_whatsapp')
  async function noAnswer(messaged) {
    const res = await run('call', { outcome: 'no_answer', messaged }, {
      success: inFollowup ? "Noted. It comes back on tomorrow's follow-ups." : 'Added to follow-ups. 2nd call at the end of your shift.',
    })
    if (res?.followup_last) setConfirm({ kind: 'no_response', last: true })
  }
  return (
    <>
      {inFollowup ? (
        <>
          <button type="button" className="op-outcome op-tone-warn" disabled={busy} onClick={() => noAnswer(false)}>📵 Didn't pick up</button>
          {!notOnWhatsapp && (
            <button type="button" className="op-outcome op-tone-neutral" disabled={busy}
              onClick={() => run('followup_message', {}, { success: 'Noted: messaged on WhatsApp Business.' })}>💬 Messaged on WhatsApp</button>
          )}
        </>
      ) : (
        <button type="button" className="op-outcome op-tone-warn" disabled={busy} onClick={() => noAnswer(!notOnWhatsapp)}
          title={notOnWhatsapp ? undefined : 'Message them on WhatsApp Business (Pending Orders label) first'}>
          {notOnWhatsapp ? "📵 Didn't pick up" : "📵 Didn't pick up · messaged"}
        </button>
      )}
      <button type="button" className="op-outcome op-tone-neutral" disabled={busy}
        onClick={() => run('call', { outcome: 'call_back' }, { success: 'Noted: call again on the next follow-up.' })}>Asked to call later</button>
      <button type="button" className="op-outcome op-tone-bad" disabled={busy}
        onClick={() => run('call', { outcome: 'wrong_number' }, { success: 'Marked wrong number.' })}>Wrong number</button>
      {inFollowup && (
        <button type="button" className="op-outcome op-tone-bad" disabled={busy}
          onClick={() => setConfirm({ kind: 'no_response', last: false })}>✕ No response, cancel…</button>
      )}
    </>
  )
}

function AddressEditor({ order, address, busy, onSave, onCancel }) {
  const [line, setLine] = useState([address.address1, address.address2].filter(Boolean).join(', '))
  const [city, setCity] = useState(address.city || order.city || '')
  const canSave = line.trim().length > 0 && city.trim().length > 0
  return (
    <form className="op-form" onSubmit={(e) => { e.preventDefault(); if (canSave) onSave({ address1: line.trim(), address2: '', city: city.trim() }) }}>
      <label className="op-label" htmlFor="ae-line">Full address (house, street, area, landmark)</label>
      <textarea id="ae-line" rows={3} value={line} onChange={(e) => setLine(e.target.value)} autoFocus />
      <label className="op-label" htmlFor="ae-city">City</label>
      <input id="ae-city" value={city} onChange={(e) => setCity(e.target.value)} />
      <div className="op-form-actions">
        <button type="button" className="op-btn" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="op-btn op-btn-primary" disabled={busy || !canSave}>{busy ? 'Saving…' : 'Save address'}</button>
      </div>
      <div className="op-hint">Saved to the Shopify order too, so the PostEx label has it.</div>
    </form>
  )
}

function Screenshots({ shots }) {
  const [urls, setUrls] = useState({})
  useEffect(() => {
    let cancelled = false
    shots.forEach((s) => {
      signedUrl('payment-proofs', s.storage_path)
        .then((u) => { if (!cancelled) setUrls((prev) => ({ ...prev, [s.id]: u })) })
        .catch(() => {})
    })
    return () => { cancelled = true }
  }, [shots])
  if (!shots.length) return null
  return (
    <div className="op-shots">
      {shots.map((s) => (
        <a key={s.id} href={urls[s.id]} target="_blank" rel="noreferrer" className="op-shot" title={`Uploaded by ${s.uploaded_by_name || '—'} · ${formatPkt(s.created_at)}`}>
          {s.mime_type === 'application/pdf' ? <span>📄 PDF</span> : urls[s.id] ? <img src={urls[s.id]} alt="Payment screenshot" /> : <span>…</span>}
        </a>
      ))}
    </div>
  )
}

// Choose a file or paste a copied image (Ctrl+V) from WhatsApp Business.
function ScreenshotUpload({ orderId, disabled, onUploaded, onError }) {
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) { setPreview(null); return undefined }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  function onPaste(e) {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'))
    if (item) {
      const blob = item.getAsFile()
      if (blob) setFile(new File([blob], `screenshot-${Date.now()}.png`, { type: blob.type || 'image/png' }))
      e.preventDefault()
    }
  }

  async function upload() {
    if (!file || busy) return
    setBusy(true)
    try {
      const res = await uploadPaymentScreenshot(orderId, file)
      setFile(null)
      onUploaded(res)
    } catch (err) {
      onError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="op-upload" tabIndex={0} onPaste={onPaste} role="group" aria-label="Payment screenshot">
      {preview ? <img src={preview} alt="Screenshot to upload" className="op-upload-preview" /> : (
        <div className="op-upload-hint">Got the screenshot on WhatsApp Business? <strong>Click here and press Ctrl+V</strong>, or choose the file.</div>
      )}
      {file && !preview && <div className="op-muted">{file.name}</div>}
      <div className="op-form-actions">
        <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf" hidden
          onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <button type="button" className="op-btn" onClick={() => inputRef.current?.click()} disabled={disabled || busy}>Choose file</button>
        <button type="button" className="op-btn op-btn-primary" onClick={upload} disabled={disabled || busy || !file}>
          {busy ? 'Uploading…' : 'Upload → Screenshot received'}
        </button>
      </div>
    </div>
  )
}
