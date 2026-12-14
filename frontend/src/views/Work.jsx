import { useEffect, useMemo, useState } from 'react'
import OrderChatPane from '../components/OrderChatPane'
import FollowupTracker from '../components/FollowupTracker'
import ConfirmDialog from '../components/ConfirmDialog'
import { useStaff } from '../utils/staffContext'
import { orderAction, startShift, endShift, errorText } from '../utils/api'
import { useBoxes, countTypes } from '../utils/boxes'
import {
  PAYMENT_LABELS, FLAG_LABELS, PENDING_TYPES, BOX_LABELS, DEFAULT_CANCEL_REASONS, NO_RESPONSE_REASON,
  pendingType, orderBox, formatAge, formatPkt, followupLink, phoneForDialing, money, formatAddressLines,
  pktDate, isLateStart,
} from '../utils/workflow'
import './views.css'
import './work.css'

const TYPE_BY_ID = Object.fromEntries(PENDING_TYPES.map((t) => [t.id, t]))

function greeting(now) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Karachi' }).format(now))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}
const dateLabel = (now) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Karachi' }).format(now)
const dayTime = (ms) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' }).format(ms)
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// What a shift leaves behind (shown at End shift and saved with it).
function leftovers(b) {
  const types = countTypes(b.pending)
  return {
    pending: b.pending.length,
    not_called: b.pending.filter((o) => ['not_confirmed', 'notwa', 'bank'].includes(pendingType(o)) && !o.call_attempts).length,
    confirmed_not_ready: types.confirmed || 0,
    booked_replies: types.booked_reply || 0,
    followups_due: b.followupsDue.length,
    ready_not_booked: b.ready.length,
    to_pull: b.toPull.length,
    to_check: b.toCheck.length,
  }
}

export default function Work({ data, isMobileView, onChatOpenChange, onGoToInbox }) {
  const { orders, conversations, config, loading, error, now, upsertOrder, shifts, setShifts } = data
  const staff = useStaff()
  const isAdmin = staff?.role === 'admin'
  const b = useBoxes(data)
  const [tab, setTab] = useState('pending')
  const [selected, setSelected] = useState(null)
  const [search, setSearch] = useState('')
  const [shiftBusy, setShiftBusy] = useState(false)
  const [shiftErr, setShiftErr] = useState(null)
  const [askEnd, setAskEnd] = useState(false)

  useEffect(() => { onChatOpenChange?.(!!selected) }, [selected, onChatOpenChange])
  useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange])

  const today = pktDate(now)
  const myShifts = useMemo(() => shifts.filter((s) => s.staff_id === staff?.user_id), [shifts, staff])
  const shiftToday = myShifts.find((s) => pktDate(Date.parse(s.started_at)) === today) || null
  const onShift = shiftToday && !shiftToday.ended_at
  const unread = useMemo(() => conversations.filter((c) => (c.unread_count || 0) > 0).length, [conversations])

  async function doStart() {
    setShiftBusy(true); setShiftErr(null)
    try {
      const res = await startShift()
      if (res.shift) setShifts((prev) => [res.shift, ...prev.filter((s) => s.id !== res.shift.id)])
    } catch (err) { setShiftErr(errorText(err, "Couldn't start the shift.")) } finally { setShiftBusy(false) }
  }
  async function doEnd() {
    setShiftBusy(true); setShiftErr(null)
    try {
      const res = await endShift(leftovers(b))
      if (res.shift) setShifts((prev) => prev.map((s) => (s.id === res.shift.id ? res.shift : s)))
      setAskEnd(false)
    } catch (err) { setShiftErr(errorText(err, "Couldn't end the shift.")) } finally { setShiftBusy(false) }
  }

  const term = search.trim().toLowerCase()
  const results = useMemo(() => (!term ? null : orders.filter((o) => (o.customer_name || '').toLowerCase().includes(term)
    || (o.phone || '').includes(term.replace(/^0/, '92').replace(/\D/g, '') || '§')
    || (o.order_number || '').toLowerCase().includes(term.replace(/^#?/, '#'))).slice(0, 60)), [term, orders])

  const open = (o) => setSelected({ conversationId: o.conversation_id || null, orderId: o.id })
  const pane = selected && (
    <OrderChatPane selected={selected} data={data} isMobileView={isMobileView} onClose={() => setSelected(null)} />
  )
  if (isMobileView && pane) return pane

  const rowProps = { now, selected, onOpen: open, onUpdated: upsertOrder, config }
  const tabs = [
    { id: 'pending', label: 'Pending', count: b.pending.length, tone: b.pending.length ? 'main' : 'done' },
    { id: 'followups', label: 'Follow-ups', count: b.followupsDue.length, sub: b.followups.length > b.followupsDue.length ? `${b.followups.length} in list` : null, tone: b.followupsDue.length ? 'warn' : 'done' },
    { id: 'ready', label: 'Ready to book', count: b.ready.length, tone: 'ready' },
    { id: 'screenshot', label: 'Screenshots', count: b.screenshot.length, tone: 'bank' },
    { id: 'cancelled', label: 'Cancelled', count: b.toPull.length + b.toCheck.length, alert: b.toPull.length > 0, tone: b.toPull.length ? 'bad' : 'quiet' },
    { id: 'archive', label: 'Archive', count: b.archive.length, tone: 'quiet' },
  ]
  const firstName = (staff?.name || '').split(' ')[0]

  return (
    <div className={`orders-layout ${pane ? 'has-chat' : ''}`}>
      <div className="dp">
        <div className="dp-inner">
          <header className="wk-head">
            <div>
              <p className="dp-date">{dateLabel(now)}</p>
              <h1>{greeting(now)}{firstName ? `, ${firstName}` : ''}</h1>
              <p className="wk-goal">Your job: bring <strong>Pending</strong> to <strong>0</strong>. Every order you handle moves to its box.</p>
            </div>
            {!isAdmin && (
              <ShiftStatus shift={shiftToday} onShift={onShift} busy={shiftBusy}
                onStart={doStart} onEnd={() => setAskEnd(true)} />
            )}
          </header>

          {!isAdmin && !onShift && !shiftToday && (
            <StartCard b={b} busy={shiftBusy} onStart={doStart} unread={unread} />
          )}
          {shiftErr && <div className="td-error">{shiftErr}</div>}
          {config && config.shopify_connected === false && (
            <div className="td-error">Shopify isn't connected, so READY and address changes won't reach Shopify. Tell an admin.</div>
          )}
          {error && <div className="td-error">{error}</div>}
          {b.toPull.length > 0 && tab !== 'cancelled' && (
            <button type="button" className="wk-alert" onClick={() => setTab('cancelled')}>
              <strong>{plural(b.toPull.length, 'parcel')} to pull before dispatch.</strong> Cancelled after booking. Open Cancelled →
            </button>
          )}

          <div className="wk-tabs-row">
            <nav className="wk-tabs" aria-label="Boxes">
              {tabs.map((t) => (
                <button key={t.id} type="button" className={`wk-tab wk-tone-${t.tone} ${tab === t.id && !term ? 'is-active' : ''}`}
                  onClick={() => { setTab(t.id); setSearch('') }}>
                  <span className="wk-tab-label">{t.label}</span>
                  <span className={`wk-tab-count ${t.alert ? 'is-alert' : ''}`}>{t.count}</span>
                  {t.sub && <span className="wk-tab-sub">{t.sub}</span>}
                </button>
              ))}
            </nav>
            <input className="dp-search wk-search" type="search" placeholder="Find any order: name, phone or #"
              value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          {results ? (
            <section className="wk-panel">
              <h2 className="wk-h2">Search results <span>{results.length}</span></h2>
              {results.length === 0 ? <p className="dp-empty">No order matches.</p> : (
                <OrderList orders={results} mode="search" {...rowProps} />
              )}
            </section>
          ) : (
            <section className="wk-panel">
              {tab === 'pending' && <PendingBox b={b} unread={unread} onGoToInbox={onGoToInbox} loading={loading} rowProps={rowProps} />}
              {tab === 'followups' && <FollowupsBox b={b} rowProps={rowProps} />}
              {tab === 'ready' && <ReadyBox b={b} rowProps={rowProps} />}
              {tab === 'screenshot' && <ScreenshotBox b={b} rowProps={rowProps} />}
              {tab === 'cancelled' && <CancelledBox b={b} rowProps={rowProps} />}
              {tab === 'archive' && <ArchiveBox b={b} rowProps={rowProps} />}
            </section>
          )}
        </div>
      </div>
      {pane}

      {askEnd && (
        <ConfirmDialog title="End your shift?" confirmLabel="End shift" busy={shiftBusy}
          onCancel={() => setAskEnd(false)} onConfirm={doEnd}>
          <EndSummary left={leftovers(b)} />
        </ConfirmDialog>
      )}
    </div>
  )
}

function ShiftStatus({ shift, onShift, busy, onStart, onEnd }) {
  if (onShift) {
    return (
      <div className="wk-shift is-on">
        <span className="wk-shift-dot" aria-hidden />
        <div>
          <strong>On shift</strong>
          <span className={isLateStart(shift.started_at) ? 'wk-late' : ''}>since {formatPkt(shift.started_at, { noDate: true })}</span>
        </div>
        <button type="button" className="dp-btn" disabled={busy} onClick={onEnd}>End shift</button>
      </div>
    )
  }
  if (shift?.ended_at) {
    return (
      <div className="wk-shift">
        <div>
          <strong>Shift ended</strong>
          <span>{formatPkt(shift.started_at, { noDate: true })} – {formatPkt(shift.ended_at, { noDate: true })}</span>
        </div>
        <button type="button" className="dp-btn" disabled={busy} onClick={onStart}>Start again</button>
      </div>
    )
  }
  return (
    <div className="wk-shift is-off">
      <div><strong>Not on shift</strong><span>Press Start shift below</span></div>
    </div>
  )
}

function StartCard({ b, busy, onStart, unread }) {
  const types = countTypes(b.pendingNew)
  const parts = [
    types.confirmed && `${types.confirmed} confirmed by customer`,
    types.not_confirmed && `${types.not_confirmed} not confirmed`,
    types.bank && `${types.bank} bank deposit`,
    types.notwa && `${types.notwa} not on WhatsApp`,
  ].filter(Boolean)
  return (
    <section className="wk-start">
      <div className="wk-start-text">
        <h2>{b.pendingNew.length} new {b.pendingNew.length === 1 ? 'order' : 'orders'} since your last shift{b.since ? <span> ({dayTime(b.since)})</span> : null}</h2>
        {parts.length > 0 && <p>{parts.join(' · ')}</p>}
        <ul className="wk-start-list">
          {types.booked_reply > 0 && <li className="is-bad">{plural(types.booked_reply, 'customer')} wrote after booking (check for cancellations first)</li>}
          {types.back > 0 && <li>{plural(types.back, 'order')} back from the archive (customer replied)</li>}
          <li>Still in Pending from before: <strong>{b.pendingEarlier.length}</strong></li>
          <li>Follow-ups to call today: <strong>{b.followupsDue.length}</strong></li>
          {b.toCheck.length > 0 && <li>Cancelled by customers, to check: <strong>{b.toCheck.length}</strong></li>}
          {b.toPull.length > 0 && <li className="is-bad">Parcels to pull before dispatch: <strong>{b.toPull.length}</strong></li>}
          {unread > 0 && <li>Unread chats: <strong>{unread}</strong> (reply first: cancellations and address changes often come here)</li>}
        </ul>
      </div>
      <button type="button" className="wk-start-btn" disabled={busy} onClick={onStart}>{busy ? 'Starting…' : 'Start shift'}</button>
    </section>
  )
}

function EndSummary({ left }) {
  const lines = [
    [left.pending, `${plural(left.pending, 'order')} in Pending`, [
      left.not_called && `${left.not_called} not called yet`,
      left.confirmed_not_ready && `${left.confirmed_not_ready} confirmed, address not checked`,
      left.booked_replies && `${left.booked_replies} replies on booked orders`,
    ].filter(Boolean).join(', ')],
    [left.followups_due, `${plural(left.followups_due, 'follow-up')} not called today`],
    [left.ready_not_booked, `${plural(left.ready_not_booked, 'order')} READY but not booked`],
    [left.to_pull, `${plural(left.to_pull, 'parcel')} to pull before dispatch`],
    [left.to_check, `${plural(left.to_check, 'cancellation')} not checked`],
  ]
  const any = lines.some(([n]) => n > 0)
  return (
    <>
      {any ? <p>You're leaving:</p> : <p>Everything is done. Pending is at 0. ✓</p>}
      {any && (
        <ul className="wk-end-list">
          {lines.filter(([n]) => n > 0).map(([, text, detail]) => (
            <li key={text}><strong>{text}</strong>{detail ? ` (${detail})` : ''}</li>
          ))}
        </ul>
      )}
      <p className="op-muted">Anything left stays in its box and shows as “From earlier” at your next shift.</p>
    </>
  )
}

// ---------- Boxes ----------

function PendingBox({ b, unread, onGoToInbox, loading, rowProps }) {
  const [type, setType] = useState('all')
  const counts = countTypes(b.pending)
  const match = (o) => type === 'all' || (type === 'back' ? !!o.back_from_archive_at : pendingType(o) === type)
  const shownNew = b.pendingNew.filter(match)
  const shownEarlier = b.pendingEarlier.filter(match)
  const chips = [
    { id: 'all', label: 'All', n: b.pending.length },
    ...PENDING_TYPES.map((t) => ({ id: t.id, label: t.short || t.label, n: counts[t.id] || 0, tone: t.tone })),
    { id: 'back', label: 'Back from archive', n: counts.back, tone: 'blue' },
  ].filter((c) => c.id === 'all' || c.n > 0)
  if (!b.pending.length) {
    return (
      <div className="wk-zero">
        <div className="wk-zero-num">0</div>
        <p>{loading ? 'Loading…' : 'Pending is clear. Every order is in its box. ✓'}</p>
        {unread > 0 && <button type="button" className="dp-btn dp-btn-primary" onClick={onGoToInbox}>Reply to {plural(unread, 'unread chat')}</button>}
      </div>
    )
  }
  return (
    <>
      <div className="wk-chips" role="group" aria-label="Order type">
        {chips.map((c) => (
          <button key={c.id} type="button" className={`wk-chip ${c.tone ? `wk-t-${c.tone}` : ''} ${type === c.id ? 'is-active' : ''}`}
            onClick={() => setType(c.id)}>{c.label} <b>{c.n}</b></button>
        ))}
      </div>
      {type !== 'all' && TYPE_BY_ID[type] && <p className="dp-what">{TYPE_BY_ID[type].hint}</p>}
      {unread > 0 && (
        <p className="wk-tip">💬 {plural(unread, 'unread chat')}. Reply there first: cancellations and address changes often arrive on WhatsApp. <button type="button" className="op-link" onClick={onGoToInbox}>Open Inbox</button></p>
      )}
      <h2 className="wk-h2">New since your last shift <span>{shownNew.length}</span></h2>
      {shownNew.length ? <OrderList orders={shownNew} mode="pending" isNew {...rowProps} /> : <p className="dp-empty">None.</p>}
      <h2 className="wk-h2 wk-h2-earlier">From earlier <span>{shownEarlier.length}</span></h2>
      {shownEarlier.length ? <OrderList orders={shownEarlier} mode="pending" {...rowProps} /> : <p className="dp-empty">None.</p>}
    </>
  )
}

function FollowupsBox({ b, rowProps }) {
  const sections = [
    { step: 3, title: 'Day 3 – last call', hint: 'No answer → cancel as “no response”.' },
    { step: 2, title: 'Day 2 – call', hint: '' },
    { step: 1, title: 'Day 1 – 2nd call', hint: 'At the end of your shift.' },
  ]
  return (
    <>
      <p className="dp-what">Customers who didn't pick up. Call each one once today. Confirmed → address check → READY. No answer → it comes back tomorrow. Day 3 no answer → cancelled as no response.</p>
      {b.followupsDue.length === 0 && <p className="wk-done">✓ All follow-ups called for today.</p>}
      {sections.map((sec) => {
        const rows = b.followupsDue.filter((o) => (o.followup_step || 1) === sec.step)
        if (!rows.length) return null
        return (
          <div key={sec.step} className="dp-fu-section">
            <h4 className={`dp-sub dp-fu-day dp-fu-day-${sec.step}`}>{sec.title} <span>{rows.length}</span>{sec.hint && <em>{sec.hint}</em>}</h4>
            <OrderList orders={rows} mode="followup" {...rowProps} />
          </div>
        )
      })}
      {b.followupsDoneToday.length > 0 && (
        <>
          <h2 className="wk-h2 wk-h2-earlier">Called today, back tomorrow <span>{b.followupsDoneToday.length}</span></h2>
          <OrderList orders={b.followupsDoneToday} mode="followup_done" {...rowProps} compact />
        </>
      )}
    </>
  )
}

function ReadyBox({ b, rowProps }) {
  const n = b.ready.length
  return (
    <>
      {n === 0 ? <p className="wk-done">Nothing waiting to be booked.</p> : (
        <ol className="dp-howto">
          <li>In Shopify, open <strong>Orders → “Ready to book”</strong>. It should show <strong>{n}</strong> {n === 1 ? 'order' : 'orders'}.</li>
          <li>Select all → <strong>Book with PostEx</strong>.</li>
          <li>Download the labels PDF and send it to the team WhatsApp group.</li>
        </ol>
      )}
      {n > 0 && <p className="dp-small">Booked orders leave this box by themselves once Shopify marks them fulfilled.</p>}
      {n > 0 && <OrderList orders={b.ready} mode="ready" compact {...rowProps} />}
    </>
  )
}

function ScreenshotBox({ b, rowProps }) {
  return (
    <>
      <p className="dp-what">Bank orders with the payment screenshot in. An admin checks the bank: paid → Ready to book; not received → back to Pending. Nothing for you to do here.</p>
      {b.screenshot.length ? <OrderList orders={b.screenshot} mode="screenshot" compact {...rowProps} /> : <p className="dp-empty">None.</p>}
    </>
  )
}

function CancelledBox({ b, rowProps }) {
  return (
    <>
      <div className={`wk-pull ${b.toPull.length ? 'is-alert' : 'is-clear'}`}>
        <h2>Pull before dispatch <span>{b.toPull.length}</span></h2>
        <p>Cancelled after booking: these customers already got the fulfilment message. Before the courier scans the parcels, take each one out by its tracking number and cancel the booking in PostEx, then press <strong>Pulled</strong>. This must be <strong>0</strong> before dispatch.</p>
        {b.toPull.length > 0 ? <OrderList orders={b.toPull} mode="pull" {...rowProps} /> : <p className="wk-done">✓ Nothing to pull. Safe to dispatch.</p>}
      </div>
      <h2 className="wk-h2">Check <span>{b.toCheck.length}</span></h2>
      <p className="dp-small">Customer pressed Cancel on WhatsApp. Ask the reason. If it was a mistake, press Reopen (back to Pending).</p>
      {b.toCheck.length ? <OrderList orders={b.toCheck} mode="check" {...rowProps} /> : <p className="dp-empty">None.</p>}
      <h2 className="wk-h2 wk-h2-earlier">Cancelled, last 7 days <span>{b.cancelledRecent.length}</span></h2>
      <p className="dp-small">Final. An admin cancels these in Shopify. Older cancellations: use search.</p>
      {b.cancelledRecent.length ? <OrderList orders={b.cancelledRecent} mode="cancelled" compact {...rowProps} /> : <p className="dp-empty">None.</p>}
    </>
  )
}

function ArchiveBox({ b, rowProps }) {
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(40)
  const term = q.trim().toLowerCase()
  const list = term ? b.archive.filter((o) => (o.customer_name || '').toLowerCase().includes(term)
    || (o.phone || '').includes(term) || (o.order_number || '').toLowerCase().includes(term)) : b.archive
  return (
    <>
      <p className="dp-what">Old orders from before the fresh start. They are not on any work list, but nothing is deleted. When a customer replies on WhatsApp, the order comes back to Pending by itself. You can also move one back by hand.</p>
      <input className="dp-search wk-archive-search" type="search" placeholder="Search the archive" value={q} onChange={(e) => setQ(e.target.value)} />
      {list.length ? <OrderList orders={list.slice(0, limit)} mode="archive" {...rowProps} /> : <p className="dp-empty">Nothing found.</p>}
      {list.length > limit && <button type="button" className="dp-btn wk-more" onClick={() => setLimit(limit + 60)}>Show more ({list.length - limit} left)</button>}
    </>
  )
}

// ---------- Rows ----------

function OrderList({ orders, mode, compact, isNew, ...rest }) {
  return (
    <ul className={`dp-list ${compact ? 'is-compact' : ''}`}>
      {orders.map((o) => (
        <OrderLine key={o.id} order={o} mode={mode} compact={compact} isNew={isNew}
          isOpen={rest.selected?.orderId === o.id} {...rest} />
      ))}
    </ul>
  )
}

function OrderLine({ order, mode, now, isOpen, onOpen, onUpdated, compact, isNew, config }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [ask, setAsk] = useState(null) // 'no_response' | 'cancel'
  const [reason, setReason] = useState('')
  const type = pendingType(order)
  const t = TYPE_BY_ID[type]
  const address = formatAddressLines(order.shipping_address).join(', ')
  const warnings = ['refused_before', 'wrong_number', 'shopify_sync_failed']
    .filter((f) => (order.flags || []).includes(f)).map((f) => FLAG_LABELS[f])
  const isBank = order.payment_method === 'bank'
  const reasons = config?.cancel_reasons || DEFAULT_CANCEL_REASONS

  async function run(e, action, body = {}, fallback = 'Something went wrong. Open the order and try again.') {
    e?.stopPropagation()
    setBusy(true)
    setErr(null)
    try {
      const res = await orderAction(order.id, action, body)
      if (res?.order) onUpdated?.(res.order)
      return res
    } catch (ex) {
      setErr(errorText(ex, fallback))
      return null
    } finally {
      setBusy(false)
    }
  }
  async function noAnswer(e, messaged) {
    const res = await run(e, 'call', { outcome: 'no_answer', messaged })
    if (res?.followup_last) setAsk('no_response')
  }

  let note = null
  if (mode === 'check' || mode === 'cancelled' || mode === 'pull') {
    note = [order.cancel_reason ? `Reason: ${order.cancel_reason}` : 'No reason yet',
      order.stage_changed_by && `by ${order.stage_changed_by}`, order.stage_changed_at && formatPkt(order.stage_changed_at)].filter(Boolean).join(' · ')
  } else if (mode === 'archive') {
    note = `Archived ${order.archived_at ? formatPkt(order.archived_at).split(',')[0] : ''}${order.call_attempts ? ` · ${plural(order.call_attempts, 'call')} before` : ''}`
  } else if (mode === 'ready') {
    note = order.ready_by ? `READY by ${order.ready_by} · ${formatPkt(order.ready_at)}` : null
  } else if (type === 'booked_reply') {
    note = `Booked ${order.stage_changed_at ? formatPkt(order.stage_changed_at) : ''}${order.tracking_number ? ` · ${order.tracking_number}` : ''} · customer wrote ${formatAge(order.booked_reply_at, now)} ago`
  } else if (isBank && order.payment_status && order.payment_status !== 'none') {
    note = PAYMENT_LABELS[order.payment_status]
  } else if (order.call_attempts) {
    note = `${plural(order.call_attempts, 'call')} so far`
  }

  const showType = mode === 'pending' || mode === 'search'
  const box = mode === 'search' ? orderBox(order) : null
  const go = () => onOpen(order)
  const inFollowup = mode === 'followup' || mode === 'followup_done'
  return (
    <li className={`dp-row ${isOpen ? 'is-open' : ''} ${type === 'booked_reply' && mode === 'pending' ? 'is-urgent' : ''}`}
      onClick={go} onKeyDown={(e) => e.key === 'Enter' && go()} tabIndex={0}>
      <div className="dp-row-main">
        <div className="dp-row-line1">
          <strong>{order.customer_name || 'Customer'}</strong>
          <span className="dp-ordno">{order.order_number}</span>
          {showType && mode === 'pending' && t && <span className={`wk-tag wk-t-${t.tone}`}>{t.short || t.label}</span>}
          {mode === 'search' && <span className="wk-tag wk-t-grey">{box ? BOX_LABELS[box] : (order.stage === 'shipped' ? 'Shipped' : order.stage)}</span>}
          {order.back_from_archive_at && mode === 'pending' && <span className="wk-tag wk-t-blue">Back from archive</span>}
          {isNew && type !== 'booked_reply' && <span className="wk-tag wk-t-new">New</span>}
          {isBank && type !== 'bank' && <span className="dp-chip dp-chip-bank">Bank</span>}
          {(order.flags || []).includes('not_on_whatsapp') && inFollowup && <span className="dp-chip dp-chip-warn">Not on WhatsApp</span>}
          <span className="dp-age">{formatAge(order.order_created_at, now)} ago</span>
        </div>
        {!compact && (
          <div className="dp-row-line2 is-address">
            {address || 'No address'}<span className="dp-dim"> · {order.items_text}</span>
          </div>
        )}
        {inFollowup && <FollowupTracker order={order} />}
        {(note || warnings.length > 0 || err || (mode === 'pending' && order.back_from_archive_at)) && (
          <div className="dp-row-line3">
            {note && <span>{note}</span>}
            {mode === 'pending' && order.back_from_archive_at && (
              <button type="button" className="op-link" disabled={busy} title="The customer's message wasn't about this order"
                onClick={(e) => run(e, 'archive')}>↩ Not about this order? Back to archive</button>
            )}
            {warnings.length > 0 && <span className="dp-warn">⚠ {warnings.join(' · ')}</span>}
            {err && <span className="dp-err">{err}</span>}
          </div>
        )}
        {ask === 'no_response' && (
          <div className="dp-ask" onClick={(e) => e.stopPropagation()}>
            <span>That was the last call. Cancel as “{NO_RESPONSE_REASON}”?</span>
            <button type="button" className="dp-btn dp-btn-danger" disabled={busy}
              onClick={async (e) => { if (await run(e, 'cancel_no_response', {}, "Couldn't cancel. Open the order.")) setAsk(null) }}>Yes, cancel</button>
            <button type="button" className="dp-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); setAsk(null) }}>Not yet</button>
          </div>
        )}
        {ask === 'cancel' && (
          <div className="dp-ask" onClick={(e) => e.stopPropagation()}>
            <span>Cancel after booking. Reason:</span>
            <select value={reason} onChange={(e) => setReason(e.target.value)} className="wk-select">
              <option value="">Choose…</option>
              {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button type="button" className="dp-btn dp-btn-danger" disabled={busy || !reason}
              onClick={async (e) => { if (await run(e, 'cancel', { reason })) setAsk(null) }}>Cancel → pull before dispatch</button>
            <button type="button" className="dp-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); setAsk(null) }}>Back</button>
          </div>
        )}
      </div>
      <div className="dp-row-side" onClick={(e) => e.stopPropagation()}>
        <span className="dp-amount">{money(order.total)}</span>
        <div className="dp-actions">
          <RowButtons mode={mode} type={type} order={order} busy={busy} run={run} noAnswer={noAnswer} setAsk={setAsk} go={go} config={config} />
        </div>
      </div>
    </li>
  )
}

function RowButtons({ mode, type, order, busy, run, noAnswer, setAsk, go, config }) {
  const call = <a className="dp-btn dp-btn-soft" href={`tel:${phoneForDialing(order.phone)}`}>📞 Call</a>
  const notOnWa = (order.flags || []).includes('not_on_whatsapp')
  const waLink = followupLink(order.phone, order, config)
  const wa = !notOnWa && (
    <a className="dp-btn dp-btn-soft" href={waLink.href} target="_blank" rel="noreferrer" title={waLink.title}>💬 WhatsApp</a>
  )
  const openBtn = <button type="button" className="dp-btn" onClick={go}>Open</button>
  const saving = busy ? 'Saving…' : null
  if (mode === 'pending') {
    if (type === 'booked_reply') {
      return (
        <>
          <button type="button" className="dp-btn dp-btn-primary" onClick={go}>Read chat</button>
          <button type="button" className="dp-btn" disabled={busy} title="Not a cancellation: it stays booked"
            onClick={(e) => run(e, 'booked_reply_done')}>{saving || '✓ Not a cancellation'}</button>
          <button type="button" className="dp-btn dp-btn-danger" disabled={busy} onClick={() => setAsk('cancel')}>Cancel…</button>
        </>
      )
    }
    if (type === 'confirmed') {
      return (
        <>
          <button type="button" className="dp-btn dp-btn-ready" disabled={busy}
            onClick={(e) => run(e, 'mark_ready', {}, "Couldn't mark READY. Open the order to see why.")}>{saving || '✓ Mark READY'}</button>
          {wa}{openBtn}
        </>
      )
    }
    if (type === 'bank') {
      return (
        <>
          {wa}
          <button type="button" className="dp-btn dp-btn-warn" disabled={busy} onClick={(e) => noAnswer(e, true)}>{saving || '📵 No answer · messaged'}</button>
          {openBtn}
        </>
      )
    }
    return (
      <>
        {call}
        {wa}
        <button type="button" className="dp-btn dp-btn-warn" disabled={busy} onClick={(e) => noAnswer(e, type !== 'notwa')}
          title={type === 'notwa' ? undefined : "Didn't pick up, and you messaged them on WhatsApp Business"}>
          {saving || (type === 'notwa' ? '📵 No answer' : '📵 No answer · messaged')}
        </button>
        {openBtn}
      </>
    )
  }
  if (mode === 'followup') {
    return (<>{call}{wa}<button type="button" className="dp-btn dp-btn-warn" disabled={busy} onClick={(e) => noAnswer(e, false)}>{saving || '📵 No answer'}</button>{openBtn}</>)
  }
  if (mode === 'pull') {
    return (<><button type="button" className="dp-btn dp-btn-primary" disabled={busy} onClick={(e) => run(e, 'pulled')}>{saving || '✓ Pulled'}</button>{openBtn}</>)
  }
  if (mode === 'check') {
    return (
      <>
        <button type="button" className="dp-btn" disabled={busy} onClick={(e) => run(e, 'reopen')}>Reopen</button>
        <button type="button" className="dp-btn dp-btn-primary" disabled={busy} onClick={(e) => run(e, 'cancel_checked')}>{saving || '✓ Confirm cancel'}</button>
        {openBtn}
      </>
    )
  }
  if (mode === 'archive') {
    return (<><button type="button" className="dp-btn dp-btn-primary" disabled={busy} onClick={(e) => run(e, 'unarchive')}>{saving || '↩ Move back to Pending'}</button>{openBtn}</>)
  }
  return openBtn
}
