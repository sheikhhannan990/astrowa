import { useEffect, useMemo, useState } from 'react'
import OrderChatPane from '../components/OrderChatPane'
import FollowupTracker from '../components/FollowupTracker'
import { useStaff } from '../utils/staffContext'
import { orderAction, errorText } from '../utils/api'
import {
  PAYMENT_LABELS, ACTIVE_DAYS, FLAG_LABELS, workQueue, isOldForWork, formatAge,
  whatsappLink, phoneForDialing, money, formatAddressLines, startOfTodayPKT,
  followupDueToday, NO_RESPONSE_REASON,
} from '../utils/workflow'
import './views.css'
import './work.css'

// The handler's day, in order. Each step clears one kind of order; the goal is
// that by evening every order is READY and booked.
const STEPS = [
  {
    id: 'messages', title: 'Reply to new messages',
    what: 'Answer WhatsApp chats first. New orders and questions come in here.',
    done: 'No unread chats.',
  },
  {
    id: 'check', queue: 'check', title: 'Check addresses and mark READY',
    what: 'These customers confirmed. If the address is complete, press Mark READY. If something is missing, open the order and fix it.',
    done: 'Every confirmed order is READY.',
  },
  {
    id: 'cancelled', queue: 'cancelled', title: 'Check cancellations',
    what: 'The customer cancelled. Open each one: if it was a mistake, reopen it; otherwise ask the reason and mark it checked.',
    done: 'No cancellations to check.',
  },
  {
    id: 'notwa', queue: 'notwa', title: 'Call customers not on WhatsApp',
    what: "They can't get our message. Call to confirm the order and the address. No answer → press “No answer”. It moves to Today's follow-ups.",
    done: 'Everyone has been called.',
  },
  {
    id: 'pending', queue: 'pending', title: "Call customers who haven't confirmed",
    what: "No reply to the confirmation message yet. Call: confirmed → done. No answer → message them on WhatsApp Business (Pending Orders label), then press “No answer · messaged”. It moves to Today's follow-ups.",
    done: 'Every order is confirmed or followed up.',
  },
  {
    id: 'bank', queue: 'bank', title: 'Get bank payment screenshots',
    what: 'Ask for the payment screenshot on WhatsApp. When it arrives, open the order and add it. Or switch to COD.',
    done: 'No bank payments to chase.',
  },
  {
    id: 'followups', queue: 'followup', title: "Today's follow-ups",
    what: "Customers who didn't pick up. Call each one once today. Confirmed → it moves to Check address. No answer → it comes back tomorrow.",
    done: 'All follow-ups done for today.',
  },
  {
    id: 'book', queue: 'ready', title: 'Book READY orders and send labels',
    what: null, // its own instructions below
    done: 'Nothing waiting to be booked.',
  },
]

function greeting(now) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Karachi' }).format(now))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

const dateLabel = (now) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Karachi' }).format(now)

export default function Work({ data, isMobileView, onChatOpenChange, onGoToInbox }) {
  const { orders, openOrders, conversations, followupsByOrder, config, loading, error, now, upsertOrder } = data
  const staff = useStaff()
  const isAdmin = staff?.role === 'admin'
  const [openStep, setOpenStep] = useState(null)
  const [selected, setSelected] = useState(null)
  const [search, setSearch] = useState('')

  // Sort every open order into exactly one list. Orders older than a few days
  // in the new-order lists are not today's work: they go to the admin.
  const { lists, oldCount } = useMemo(() => {
    const lists = { check: [], cancelled: [], notwa: [], pending: [], bank: [], ready: [], followup: [], waiting_admin: [] }
    let oldCount = 0
    for (const o of openOrders) {
      const q = workQueue(o, followupsByOrder.get(o.id), now)
      if (!q || !lists[q]) continue
      if (isOldForWork(o, q, now)) { oldCount += 1; continue }
      lists[q].push(o)
    }
    for (const k of Object.keys(lists)) {
      lists[k].sort((a, b) => Date.parse(a.order_created_at) - Date.parse(b.order_created_at))
    }
    return { lists, oldCount }
  }, [openOrders, followupsByOrder, now])

  const unread = useMemo(() => conversations.filter((c) => (c.unread_count || 0) > 0).length, [conversations])
  const bookedToday = useMemo(() => {
    const start = startOfTodayPKT(now).getTime()
    return orders.filter((o) => o.stage === 'shipped' && !o.imported && Date.parse(o.updated_at) >= start).length
  }, [orders, now])

  const followDue = lists.followup.filter((o) => followupDueToday(o, now))
  const countFor = (step) => (step.id === 'messages' ? unread : step.id === 'followups'
    ? followDue.length : lists[step.queue].length)
  const todo = lists.check.length + lists.notwa.length + lists.pending.length + lists.bank.length + lists.followup.length
  const ready = lists.ready.length
  const total = bookedToday + ready + todo
  const current = STEPS.find((s) => countFor(s) > 0)
  const expanded = openStep ?? current?.id ?? null

  useEffect(() => { onChatOpenChange?.(!!selected) }, [selected, onChatOpenChange])
  useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange])

  const term = search.trim().toLowerCase()
  const results = useMemo(() => !term ? null : openOrders.filter((o) => (o.customer_name || '').toLowerCase().includes(term)
    || (o.phone || '').includes(term) || (o.order_number || '').toLowerCase().includes(term)).slice(0, 50), [term, openOrders])

  const open = (o) => setSelected({ conversationId: o.conversation_id || null, orderId: o.id })
  const pane = selected && (
    <OrderChatPane selected={selected} data={data} isMobileView={isMobileView} onClose={() => setSelected(null)} />
  )
  if (isMobileView && pane) return pane

  const firstName = (staff?.name || '').split(' ')[0]
  const pct = (n) => (total ? `${(n / total) * 100}%` : '0%')

  return (
    <div className={`orders-layout ${pane ? 'has-chat' : ''}`}>
      <div className="dp">
        <div className="dp-inner">
          <header className="dp-hero">
            <div className="dp-hello">
              <p className="dp-date">{dateLabel(now)}</p>
              <h1>{greeting(now)}{firstName ? `, ${firstName}` : ''}</h1>
              <p className="dp-goal">Today's goal: every order <strong>READY</strong> and booked by the end of the day.</p>
            </div>
            <div className="dp-progress" aria-label="Today's progress">
              <div className="dp-progress-top">
                <strong>{bookedToday + ready}</strong> of {total} orders ready or booked
              </div>
              <div className="dp-bar" role="img" aria-label={`${bookedToday} booked, ${ready} ready, ${todo} to do`}>
                <span className="dp-bar-booked" style={{ width: pct(bookedToday) }} />
                <span className="dp-bar-ready" style={{ width: pct(ready) }} />
              </div>
              <div className="dp-legend">
                <span><i className="dp-k-booked" />{bookedToday} booked</span>
                <span><i className="dp-k-ready" />{ready} ready to book</span>
                <span><i className="dp-k-todo" />{todo} to do</span>
              </div>
            </div>
          </header>

          <div className="dp-toolbar">
            {current
              ? <p className="dp-next">Next: <strong>{current.title}</strong></p>
              : <p className="dp-next dp-next-done">{loading ? 'Loading your day…' : 'All clear. Nothing waiting for you right now. ✓'}</p>}
            <input className="dp-search" type="search" placeholder="Find an order: name, phone or #" value={search}
              onChange={(e) => setSearch(e.target.value)} />
          </div>

          {config && config.shopify_connected === false && (
            <div className="td-error">Shopify isn't connected, so READY and address changes won't reach Shopify. Tell an admin.</div>
          )}
          {error && <div className="td-error">{error}</div>}

          {results ? (
            <section className="dp-card dp-open">
              <div className="dp-card-head is-static">
                <span className="dp-num">🔍</span>
                <span className="dp-title">Search results</span>
                <span className="dp-count">{results.length}</span>
              </div>
              <div className="dp-card-body">
                {results.length === 0
                  ? <p className="dp-empty">No open order matches. Shipped and cancelled orders are on the Orders page.</p>
                  : <OrderList orders={results} step="search" now={now} followupsByOrder={followupsByOrder}
                      selected={selected} onOpen={open} onUpdated={upsertOrder} />}
              </div>
            </section>
          ) : (
            <ol className="dp-steps">
              {STEPS.map((step, i) => {
                const count = countFor(step)
                const isOpen = expanded === step.id
                const state = count === 0 ? 'done' : step.id === current?.id ? 'current' : 'todo'
                return (
                  <li key={step.id} className={`dp-card is-${state} ${isOpen ? 'dp-open' : ''}`}>
                    <button type="button" className="dp-card-head" aria-expanded={isOpen}
                      onClick={() => setOpenStep(isOpen ? '' : step.id)}>
                      <span className="dp-num">{state === 'done' ? '✓' : i + 1}</span>
                      <span className="dp-title">{step.title}</span>
                      <span className="dp-count">{state === 'done' ? 'Done' : `${count} ${step.id === 'messages' ? 'unread' : count === 1 ? 'order' : 'orders'}`}</span>
                      <span className="dp-chev" aria-hidden>▾</span>
                    </button>
                    {isOpen && (
                      <div className="dp-card-body">
                        <StepBody step={step} count={count} lists={lists} now={now} followupsByOrder={followupsByOrder}
                          selected={selected} onOpen={open} onUpdated={upsertOrder} onGoToInbox={onGoToInbox} ready={ready} />
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          )}

          <footer className="dp-foot">
            {lists.waiting_admin.length > 0 && <span>🧾 {lists.waiting_admin.length} bank screenshot{lists.waiting_admin.length === 1 ? '' : 's'} waiting for admin to verify. Nothing to do.</span>}
            {isAdmin && oldCount > 0 && <span>🗂 {oldCount} open orders older than {ACTIVE_DAYS} days are hidden here. See Admin → Older open orders.</span>}
          </footer>
        </div>
      </div>
      {pane}
    </div>
  )
}

function StepBody({ step, count, lists, now, followupsByOrder, selected, onOpen, onUpdated, onGoToInbox, ready }) {
  if (step.id === 'messages') {
    return (
      <>
        <p className="dp-what">{count ? step.what : step.done}</p>
        <button type="button" className="dp-btn dp-btn-primary" onClick={onGoToInbox}>Open Inbox{count ? ` (${count} unread)` : ''}</button>
      </>
    )
  }
  if (step.id === 'book') {
    return (
      <>
        {ready === 0 ? <p className="dp-what">{step.done}</p> : (
          <ol className="dp-howto">
            <li>In Shopify, open <strong>Orders → “Ready to book”</strong>. It should show <strong>{ready}</strong> order{ready === 1 ? '' : 's'}.</li>
            <li>Select all → <strong>Book with PostEx</strong>.</li>
            <li>Download the labels PDF and send it to the team WhatsApp group.</li>
          </ol>
        )}
        {ready > 0 && <p className="dp-small">Booked orders leave this list by themselves once Shopify marks them shipped.</p>}
        {ready > 0 && <OrderList orders={lists.ready} step="book" now={now} followupsByOrder={followupsByOrder}
          selected={selected} onOpen={onOpen} onUpdated={onUpdated} compact />}
      </>
    )
  }
  if (step.id === 'followups') {
    const due = lists.followup.filter((o) => followupDueToday(o, now))
    const doneToday = lists.followup.length - due.length
    const sections = [
      { step: 3, title: 'Day 3 – last call', hint: 'No answer → cancel as no response.' },
      { step: 2, title: 'Day 2 – call', hint: '' },
      { step: 1, title: 'Day 1 – 2nd call', hint: 'Do these at the end of your shift.' },
    ]
    return (
      <>
        <p className="dp-what">{count ? step.what : step.done}</p>
        {sections.map((sec) => {
          const rows = due.filter((o) => (o.followup_step || 1) === sec.step)
          if (!rows.length) return null
          return (
            <div key={sec.step} className="dp-fu-section">
              <h4 className={`dp-sub dp-fu-day dp-fu-day-${sec.step}`}>{sec.title} <span>{rows.length}</span>
                {sec.hint && <em>{sec.hint}</em>}</h4>
              <OrderList orders={rows} step="followup" now={now} followupsByOrder={followupsByOrder}
                selected={selected} onOpen={onOpen} onUpdated={onUpdated} />
            </div>
          )
        })}
        {doneToday > 0 && <p className="dp-small">✓ {doneToday} already called today. They'll be back tomorrow if they still haven't answered.</p>}
      </>
    )
  }
  const orders = lists[step.queue]
  return (
    <>
      <p className="dp-what">{count ? step.what : step.done}</p>
      {count > 0 && <OrderList orders={orders} step={step.id} now={now} followupsByOrder={followupsByOrder}
        selected={selected} onOpen={onOpen} onUpdated={onUpdated} />}
    </>
  )
}

function OrderList({ orders, step, now, followupsByOrder, selected, onOpen, onUpdated, compact }) {
  return (
    <ul className={`dp-list ${compact ? 'is-compact' : ''}`}>
      {orders.map((o) => (
        <OrderLine key={o.id} order={o} step={step} now={now}
          isOpen={selected?.orderId === o.id} onOpen={onOpen} onUpdated={onUpdated} compact={compact} />
      ))}
    </ul>
  )
}

function OrderLine({ order, step, now, isOpen, onOpen, onUpdated, compact }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [askNoResponse, setAskNoResponse] = useState(false)
  const address = formatAddressLines(order.shipping_address).join(', ')
  const warnings = ['refused_before', 'wrong_number', 'shopify_sync_failed']
    .filter((f) => (order.flags || []).includes(f)).map((f) => FLAG_LABELS[f])
  const isBank = order.payment_method === 'bank'
  const notOnWhatsapp = (order.flags || []).includes('not_on_whatsapp')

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
    if (res?.followup_last) setAskNoResponse(true)
  }

  let note = null
  if (step === 'cancelled') note = order.cancel_reason ? `Reason: ${order.cancel_reason}` : 'No reason yet'
  else if (isBank && order.payment_status && order.payment_status !== 'none') note = PAYMENT_LABELS[order.payment_status]
  else if (step === 'pending' && order.call_attempts) note = `${order.call_attempts} call${order.call_attempts === 1 ? '' : 's'} so far`

  const inFollowup = order.followup_state === 'open'
  const go = () => onOpen(order)
  return (
    <li className={`dp-row ${isOpen ? 'is-open' : ''}`} onClick={go} onKeyDown={(e) => e.key === 'Enter' && go()} tabIndex={0}>
      <div className="dp-row-main">
        <div className="dp-row-line1">
          <strong>{order.customer_name || 'Customer'}</strong>
          <span className="dp-ordno">{order.order_number}</span>
          {isBank && <span className="dp-chip dp-chip-bank">Bank</span>}
          {notOnWhatsapp && step === 'followup' && <span className="dp-chip dp-chip-warn">Not on WhatsApp</span>}
          <span className="dp-age">{formatAge(order.order_created_at, now)} ago</span>
        </div>
        {!compact && (
          <div className={`dp-row-line2 ${step === 'check' ? 'is-address' : ''}`}>
            {step === 'check' || step === 'notwa' || step === 'pending' || step === 'followup'
              ? <>{address || 'No address'}<span className="dp-dim"> · {order.items_text}</span></>
              : <>{order.items_text}<span className="dp-dim"> · {order.city || ''}</span></>}
          </div>
        )}
        {(step === 'followup' || (step === 'search' && inFollowup)) && <FollowupTracker order={order} />}
        {(note || warnings.length > 0 || err) && (
          <div className="dp-row-line3">
            {note && <span>{note}</span>}
            {warnings.length > 0 && <span className="dp-warn">⚠ {warnings.join(' · ')}</span>}
            {err && <span className="dp-err">{err}</span>}
          </div>
        )}
        {askNoResponse && (
          <div className="dp-ask" onClick={(e) => e.stopPropagation()}>
            <span>That was the last call. Cancel as “{NO_RESPONSE_REASON}”?</span>
            <button type="button" className="dp-btn dp-btn-danger" disabled={busy}
              onClick={async (e) => { if (await run(e, 'cancel_no_response', {}, "Couldn't cancel. Open the order.")) setAskNoResponse(false) }}>
              Yes, cancel
            </button>
            <button type="button" className="dp-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); setAskNoResponse(false) }}>Not yet</button>
          </div>
        )}
      </div>
      <div className="dp-row-side" onClick={(e) => e.stopPropagation()}>
        <span className="dp-amount">{money(order.total)}</span>
        <div className="dp-actions">
          {(step === 'notwa' || step === 'pending' || step === 'followup') && (
            <a className="dp-btn dp-btn-soft" href={`tel:${phoneForDialing(order.phone)}`}>📞 Call</a>
          )}
          {step === 'pending' && (
            <button type="button" className="dp-btn dp-btn-warn" disabled={busy} onClick={(e) => noAnswer(e, true)}
              title="Customer didn't pick up and you've messaged them on WhatsApp Business">
              {busy ? 'Saving…' : '📵 No answer · messaged'}
            </button>
          )}
          {(step === 'notwa' || step === 'followup') && (
            <button type="button" className="dp-btn dp-btn-warn" disabled={busy} onClick={(e) => noAnswer(e, false)}>
              {busy ? 'Saving…' : '📵 No answer'}
            </button>
          )}
          {step === 'bank' && (
            <a className="dp-btn dp-btn-soft" href={whatsappLink(order.phone)} target="_blank" rel="noreferrer">💬 WhatsApp</a>
          )}
          {step === 'check' && (
            <button type="button" className="dp-btn dp-btn-ready" disabled={busy}
              onClick={(e) => run(e, 'mark_ready', {}, "Couldn't mark READY. Open the order to see why.")}>
              {busy ? 'Saving…' : '✓ Mark READY'}
            </button>
          )}
          <button type="button" className="dp-btn" onClick={go}>Open</button>
        </div>
      </div>
    </li>
  )
}
