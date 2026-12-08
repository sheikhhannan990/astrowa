import { useEffect, useMemo, useState } from 'react'
import OrderChatPane from '../components/OrderChatPane'
import { useStaff } from '../utils/staffContext'
import {
  QUEUES, PAYMENT_LABELS, ACTIVE_DAYS, FLAG_LABELS, workQueue, isOldForWork, formatAge, formatPkt,
  whatsappLink, phoneForDialing, money, formatAddressLines,
} from '../utils/workflow'
import './views.css'
import './work.css'

const TODO = QUEUES.filter((q) => q.group === 'todo')
const WAITING = QUEUES.filter((q) => q.group === 'waiting')
// Lists where the handler is checking the address, so it's shown in the row.
const SHOW_ADDRESS = ['check', 'notwa', 'pending', 'bank', 'due', 'ready']

function greeting(now) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Karachi' }).format(now))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

// The order handler's day: a short list of lists, worked top to bottom.
export default function Work({ data, isMobileView, onChatOpenChange }) {
  const { openOrders, followupsByOrder, config, loading, error, now } = data
  const staff = useStaff()
  const [queue, setQueue] = useState(null)
  const [selected, setSelected] = useState(null) // { conversationId, orderId }
  const [search, setSearch] = useState('')
  const [showOld, setShowOld] = useState(false)

  // Each open order lands in exactly one list. Old leftovers in the new-order
  // lists are kept apart so the counts show today's real work.
  const { lists, old } = useMemo(() => {
    const lists = Object.fromEntries(QUEUES.map((q) => [q.id, []]))
    const old = Object.fromEntries(QUEUES.map((q) => [q.id, []]))
    for (const o of openOrders) {
      const q = workQueue(o, followupsByOrder.get(o.id), now)
      if (!q || !lists[q]) continue
      ;(isOldForWork(o, q, now) ? old : lists)[q].push(o)
    }
    const byDue = (a, b) => Date.parse(followupsByOrder.get(a.id)?.due_at) - Date.parse(followupsByOrder.get(b.id)?.due_at)
    const byAge = (a, b) => Date.parse(a.order_created_at) - Date.parse(b.order_created_at) // oldest first
    for (const id of Object.keys(lists)) {
      const sort = id === 'due' || id === 'scheduled' ? byDue : byAge
      lists[id].sort(sort)
      old[id].sort(sort)
    }
    return { lists, old }
  }, [openOrders, followupsByOrder, now])

  const todoTotal = TODO.reduce((n, q) => n + lists[q.id].length, 0)
  // Open the first list that has work in it.
  const active = queue || TODO.find((q) => lists[q.id].length)?.id || 'check'
  const meta = QUEUES.find((x) => x.id === active)
  useEffect(() => { setShowOld(false) }, [active])

  useEffect(() => { onChatOpenChange?.(!!selected) }, [selected, onChatOpenChange])
  useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange])

  const term = search.trim().toLowerCase()
  const matches = (o) => !term || (o.customer_name || '').toLowerCase().includes(term)
    || (o.phone || '').includes(term) || (o.order_number || '').toLowerCase().includes(term)
  // Searching looks through every list, so an order is never "lost".
  const searchResults = useMemo(() => {
    if (!term) return null
    const out = []
    for (const q of QUEUES) for (const o of [...lists[q.id], ...old[q.id]]) if (matches(o)) out.push({ o, q: q.id })
    return out
  }, [term, lists, old]) // eslint-disable-line react-hooks/exhaustive-deps

  const open = (o) => setSelected({ conversationId: o.conversation_id || null, orderId: o.id })
  const pane = selected && (
    <OrderChatPane selected={selected} data={data} isMobileView={isMobileView} onClose={() => setSelected(null)} />
  )
  if (isMobileView && pane) return pane

  const pick = (id) => { setQueue(id); setSearch('') }
  const firstName = (staff?.name || '').split(' ')[0]
  const rows = lists[active]
  const oldRows = old[active]

  return (
    <div className={`orders-layout ${pane ? 'has-chat' : ''}`}>
      <div className="wk">
        <aside className="wk-nav" aria-label="Work lists">
          <NavGroup title="To do" items={TODO} lists={lists} active={searchResults ? null : active} onPick={pick} numbered />
          <NavGroup title="Waiting" items={WAITING} lists={lists} active={searchResults ? null : active} onPick={pick} />
        </aside>

        <main className="wk-main">
          <header className="wk-top">
            <div>
              <h1>{greeting(now)}{firstName ? `, ${firstName}` : ''}</h1>
              <p className="wk-summary">
                {loading ? 'Loading…' : todoTotal === 0
                  ? 'All caught up. Nothing to do right now.'
                  : <><strong>{todoTotal}</strong> to do</>}
                {!loading && lists.ready.length > 0 && <> · <strong>{lists.ready.length}</strong> ready to book</>}
                {!loading && lists.due.length > 0 && <> · <strong className="wk-hot">{lists.due.length}</strong> call{lists.due.length === 1 ? '' : 's'} due</>}
              </p>
            </div>
            <input className="wk-search" type="search" placeholder="Search name, phone or order #" value={search}
              onChange={(e) => setSearch(e.target.value)} />
          </header>

          {config && config.shopify_connected === false && (
            <div className="td-error">Shopify isn't connected, so READY and address changes won't reach Shopify. Tell an admin.</div>
          )}
          {error && <div className="td-error">{error}</div>}

          {searchResults ? (
            <section className="wk-panel">
              <div className="wk-panel-head">
                <h2>Search results</h2>
                <span className="wk-panel-hint">{searchResults.length} order{searchResults.length === 1 ? '' : 's'}</span>
              </div>
              {searchResults.length === 0
                ? <Empty text="No open order matches. Shipped or cancelled orders are on the Orders page." />
                : <Table rows={searchResults.map((r) => r.o)} queueOf={(o) => searchResults.find((r) => r.o === o).q}
                    followupsByOrder={followupsByOrder} now={now} selected={selected} onOpen={open} showList />}
            </section>
          ) : (
            <section className="wk-panel">
              <div className="wk-panel-head">
                <h2 className={`wk-dot wk-tone-${meta.tone}`}>{meta.label}</h2>
                <span className="wk-panel-hint">{meta.hint}</span>
              </div>

              {active === 'ready' && rows.length > 0 && (
                <div className="wk-book">
                  In Shopify open <strong>Orders → “Ready to book”</strong>, select all, book with PostEx, then send the labels PDF to the team group.
                  Shopify should show <strong>{rows.length}</strong>.
                </div>
              )}

              {rows.length === 0
                ? <Empty text={loading ? 'Loading…' : 'Nothing here. ✓'} />
                : <Table rows={rows} queueOf={() => active} followupsByOrder={followupsByOrder} now={now}
                    selected={selected} onOpen={open} />}

              {oldRows.length > 0 && (
                <div className="wk-old">
                  <button type="button" className="wk-old-toggle" onClick={() => setShowOld((v) => !v)}>
                    {showOld ? 'Hide' : 'Show'} {oldRows.length} older order{oldRows.length === 1 ? '' : 's'} (more than {ACTIVE_DAYS} days old)
                  </button>
                  {showOld && (
                    <Table rows={oldRows} queueOf={() => active} followupsByOrder={followupsByOrder} now={now}
                      selected={selected} onOpen={open} muted />
                  )}
                </div>
              )}
            </section>
          )}
        </main>
      </div>
      {pane}
    </div>
  )
}

function NavGroup({ title, items, lists, active, onPick, numbered }) {
  return (
    <div className="wk-nav-group">
      <div className="wk-nav-title">{title}</div>
      {items.map((q, i) => {
        const n = lists[q.id].length
        return (
          <button key={q.id} type="button" onClick={() => onPick(q.id)} aria-current={active === q.id ? 'page' : undefined}
            className={`wk-nav-item wk-tone-${q.tone} ${active === q.id ? 'is-active' : ''} ${n ? '' : 'is-empty'}`}>
            {numbered && <span className="wk-nav-num">{i + 1}</span>}
            <span className="wk-nav-label">{q.label}</span>
            <span className="wk-nav-count">{n || ''}</span>
          </button>
        )
      })}
    </div>
  )
}

function Empty({ text }) {
  return <div className="wk-empty">{text}</div>
}

function Table({ rows, queueOf, followupsByOrder, now, selected, onOpen, muted, showList }) {
  return (
    <div className={`wk-table ${muted ? 'is-muted' : ''}`} role="table">
      <div className="wk-tr wk-th" role="row">
        <span role="columnheader">Order</span>
        <span role="columnheader">Customer</span>
        <span role="columnheader" className="wk-col-wide">Products</span>
        <span role="columnheader" className="wk-col-num">Amount</span>
        <span role="columnheader">Status</span>
        <span role="columnheader" aria-label="Actions" />
      </div>
      {rows.map((o) => (
        <Row key={o.id} order={o} queue={queueOf(o)} followup={followupsByOrder.get(o.id)} now={now}
          isOpen={selected?.orderId === o.id} onOpen={onOpen} showList={showList} />
      ))}
    </div>
  )
}

function statusFor(order, queue, followup, now) {
  if (followup) {
    const due = Date.parse(followup.due_at) <= now
    return { text: due ? `Call due · ${formatPkt(followup.due_at)}` : `Call ${formatPkt(followup.due_at)}`, tone: due ? 'bad' : 'muted' }
  }
  if (queue === 'cancelled') return { text: order.cancel_reason || 'Cancelled', tone: 'bad' }
  if (queue === 'ready') return { text: 'READY', tone: 'ready' }
  if (order.payment_method === 'bank' && order.payment_status && order.payment_status !== 'none') {
    return { text: PAYMENT_LABELS[order.payment_status], tone: 'bank' }
  }
  if (queue === 'unreachable') return { text: `${order.call_attempts || 0} calls missed`, tone: 'bad' }
  if (queue === 'check') return { text: 'Confirmed', tone: 'good' }
  if (queue === 'notwa') return { text: 'Not on WhatsApp', tone: 'warn' }
  return { text: order.call_attempts ? `${order.call_attempts} call${order.call_attempts === 1 ? '' : 's'}` : 'Waiting for reply', tone: 'warn' }
}

function Row({ order, queue, followup, now, isOpen, onOpen, showList }) {
  const status = statusFor(order, queue, followup, now)
  const warnings = ['refused_before', 'wrong_number', 'shopify_sync_failed']
    .filter((f) => (order.flags || []).includes(f)).map((f) => FLAG_LABELS[f])
  const address = SHOW_ADDRESS.includes(queue) ? formatAddressLines(order.shipping_address).join(', ') : ''
  const go = () => onOpen(order)
  const listLabel = showList ? QUEUES.find((q) => q.id === queue)?.label : null
  return (
    <div className={`wk-tr ${isOpen ? 'is-open' : ''}`} role="row" tabIndex={0} onClick={go}
      onKeyDown={(e) => e.key === 'Enter' && go()}>
      <span className="wk-order" role="cell">
        <strong>{order.order_number}</strong>
        <small>{formatAge(order.order_created_at, now)} ago</small>
      </span>
      <span className="wk-cust" role="cell">
        <strong>{order.customer_name || 'Customer'}</strong>
        <small title={address || undefined}>{address || order.city || order.phone}</small>
      </span>
      <span className="wk-col-wide wk-items" role="cell" title={order.items_text || ''}>
        {order.items_text || '—'}
        {order.payment_method === 'bank' && <em className="wk-tag">Bank</em>}
      </span>
      <span className="wk-col-num" role="cell">{money(order.total)}</span>
      <span role="cell" className="wk-status-cell">
        <span className={`wk-pill wk-pill-${status.tone}`}>{status.text}</span>
        {listLabel && <small>{listLabel}</small>}
        {warnings.length > 0 && <small className="wk-warn">⚠ {warnings.join(' · ')}</small>}
      </span>
      <span className="wk-acts" role="cell" onClick={(e) => e.stopPropagation()}>
        <a className="wk-icon" href={`tel:${phoneForDialing(order.phone)}`} title="Call" aria-label="Call">📞</a>
        <a className="wk-icon" href={whatsappLink(order.phone)} target="_blank" rel="noreferrer" title="WhatsApp Business" aria-label="WhatsApp">💬</a>
        <button type="button" className="wk-open" onClick={go}>Open</button>
      </span>
    </div>
  )
}
