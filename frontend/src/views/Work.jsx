import { useEffect, useMemo, useState } from 'react'
import OrderChatPane from '../components/OrderChatPane'
import { useStaff } from '../utils/staffContext'
import { orderAction, errorText } from '../utils/api'
import {
  PAYMENT_LABELS, ACTIVE_DAYS, FLAG_LABELS, workQueue, isOldForWork, formatAge, formatPkt,
  whatsappLink, phoneForDialing, money, formatAddressLines, startOfTodayPKT,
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
    what: "They can't get our message. Call to confirm the order and the address.",
    done: 'Everyone has been called.',
  },
  {
    id: 'pending', queue: 'pending', title: "Call customers who haven't confirmed",
    what: 'No reply to the confirmation message yet. Call, confirm the order and the address.',
    done: 'Every order is confirmed or followed up.',
  },
  {
    id: 'bank', queue: 'bank', title: 'Get bank payment screenshots',
    what: 'Ask for the payment screenshot on WhatsApp. When it arrives, open the order and add it. Or switch to COD.',
    done: 'No bank payments to chase.',
  },
  {
    id: 'book', queue: 'ready', title: 'Book READY orders and send labels',
    what: null, // its own instructions below
    done: 'Nothing waiting to be booked.',
  },
  {
    id: 'calls', queue: 'due', title: 'Follow-up calls',
    what: "Customers who didn't pick up earlier. Call again. The app schedules the next try for you.",
    done: 'No calls due right now.',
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
    const lists = { check: [], cancelled: [], notwa: [], pending: [], bank: [], ready: [], due: [], scheduled: [], unreachable: [], waiting_admin: [] }
    let oldCount = 0
    for (const o of openOrders) {
      const q = workQueue(o, followupsByOrder.get(o.id), now)
      if (!q || !lists[q]) continue
      if (isOldForWork(o, q, now)) { oldCount += 1; continue }
      lists[q].push(o)
    }
    const dueAt = (o) => Date.parse(followupsByOrder.get(o.id)?.due_at)
    for (const k of Object.keys(lists)) {
      lists[k].sort(k === 'due' || k === 'scheduled'
        ? (a, b) => dueAt(a) - dueAt(b)
        : (a, b) => Date.parse(a.order_created_at) - Date.parse(b.order_created_at))
    }
    return { lists, oldCount }
  }, [openOrders, followupsByOrder, now])

  const unread = useMemo(() => conversations.filter((c) => (c.unread_count || 0) > 0).length, [conversations])
  const bookedToday = useMemo(() => {
    const start = startOfTodayPKT(now).getTime()
    return orders.filter((o) => o.stage === 'shipped' && !o.imported && Date.parse(o.updated_at) >= start).length
  }, [orders, now])

  const countFor = (step) => (step.id === 'messages' ? unread : step.id === 'calls'
    ? lists.due.length + lists.unreachable.length : lists[step.queue].length)
  const todo = lists.check.length + lists.notwa.length + lists.pending.length + lists.bank.length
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
            {lists.scheduled.length > 0 && <span>📅 {lists.scheduled.length} call{lists.scheduled.length === 1 ? '' : 's'} scheduled later. They'll appear in Follow-up calls when due.</span>}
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
  if (step.id === 'calls') {
    return (
      <>
        <p className="dp-what">{count ? step.what : step.done}</p>
        {lists.due.length > 0 && <OrderList orders={lists.due} step="calls" now={now} followupsByOrder={followupsByOrder}
          selected={selected} onOpen={onOpen} onUpdated={onUpdated} />}
        {lists.unreachable.length > 0 && (
          <>
            <h4 className="dp-sub">Couldn't reach after 5 calls: cancel as Unreachable or try once more</h4>
            <OrderList orders={lists.unreachable} step="unreachable" now={now} followupsByOrder={followupsByOrder}
              selected={selected} onOpen={onOpen} onUpdated={onUpdated} />
          </>
        )}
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
        <OrderLine key={o.id} order={o} step={step} now={now} followup={followupsByOrder.get(o.id)}
          isOpen={selected?.orderId === o.id} onOpen={onOpen} onUpdated={onUpdated} compact={compact} />
      ))}
    </ul>
  )
}

function OrderLine({ order, step, now, followup, isOpen, onOpen, onUpdated, compact }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const address = formatAddressLines(order.shipping_address).join(', ')
  const warnings = ['refused_before', 'wrong_number', 'shopify_sync_failed']
    .filter((f) => (order.flags || []).includes(f)).map((f) => FLAG_LABELS[f])
  const isBank = order.payment_method === 'bank'

  async function markReady(e) {
    e.stopPropagation()
    setBusy(true)
    setErr(null)
    try {
      const res = await orderAction(order.id, 'mark_ready')
      if (res?.order) onUpdated?.(res.order)
    } catch (ex) {
      setErr(errorText(ex, "Couldn't mark READY. Open the order to see why."))
    } finally {
      setBusy(false)
    }
  }

  let note = null
  if (followup && (step === 'calls' || step === 'search')) note = `Call due ${formatPkt(followup.due_at)}`
  else if (step === 'cancelled') note = order.cancel_reason ? `Reason: ${order.cancel_reason}` : 'No reason yet'
  else if (step === 'unreachable') note = `${order.call_attempts || 0} calls missed`
  else if (isBank && order.payment_status && order.payment_status !== 'none') note = PAYMENT_LABELS[order.payment_status]
  else if (step === 'pending' && order.call_attempts) note = `${order.call_attempts} call${order.call_attempts === 1 ? '' : 's'} so far`

  const go = () => onOpen(order)
  return (
    <li className={`dp-row ${isOpen ? 'is-open' : ''}`} onClick={go} onKeyDown={(e) => e.key === 'Enter' && go()} tabIndex={0}>
      <div className="dp-row-main">
        <div className="dp-row-line1">
          <strong>{order.customer_name || 'Customer'}</strong>
          <span className="dp-ordno">{order.order_number}</span>
          {isBank && <span className="dp-chip dp-chip-bank">Bank</span>}
          <span className="dp-age">{formatAge(order.order_created_at, now)} ago</span>
        </div>
        {!compact && (
          <div className={`dp-row-line2 ${step === 'check' ? 'is-address' : ''}`}>
            {step === 'check' || step === 'notwa' || step === 'pending'
              ? <>{address || 'No address'}<span className="dp-dim"> · {order.items_text}</span></>
              : <>{order.items_text}<span className="dp-dim"> · {order.city || ''}</span></>}
          </div>
        )}
        {(note || warnings.length > 0 || err) && (
          <div className="dp-row-line3">
            {note && <span>{note}</span>}
            {warnings.length > 0 && <span className="dp-warn">⚠ {warnings.join(' · ')}</span>}
            {err && <span className="dp-err">{err}</span>}
          </div>
        )}
      </div>
      <div className="dp-row-side" onClick={(e) => e.stopPropagation()}>
        <span className="dp-amount">{money(order.total)}</span>
        <div className="dp-actions">
          {(step === 'notwa' || step === 'pending' || step === 'calls' || step === 'unreachable') && (
            <a className="dp-btn dp-btn-soft" href={`tel:${phoneForDialing(order.phone)}`}>📞 Call</a>
          )}
          {step === 'bank' && (
            <a className="dp-btn dp-btn-soft" href={whatsappLink(order.phone)} target="_blank" rel="noreferrer">💬 WhatsApp</a>
          )}
          {step === 'check' && (
            <button type="button" className="dp-btn dp-btn-ready" disabled={busy} onClick={markReady}>
              {busy ? 'Saving…' : '✓ Mark READY'}
            </button>
          )}
          <button type="button" className="dp-btn" onClick={go}>Open</button>
        </div>
      </div>
    </li>
  )
}
