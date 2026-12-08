import { useEffect, useMemo, useState } from 'react'
import OrderChatPane from '../components/OrderChatPane'
import {
  QUEUES, PAYMENT_LABELS, OLD_AFTER_DAYS, FLAG_LABELS, workQueue, ageDays, formatAge, formatPkt,
  whatsappLink, phoneForDialing, money, formatAddressLines,
} from '../utils/workflow'
import './views.css'
import './work.css'

const ACTION_QUEUES = ['check', 'cancelled', 'notwa', 'pending', 'bank', 'due', 'unreachable']
// Lists where the handler is checking the address, so it's shown in the row.
const SHOW_ADDRESS = ['check', 'notwa', 'pending', 'bank', 'due', 'ready']

// The order handler's day, as lists to clear in order. Every list ignores
// the order date: an order stays in its list until it has a final status.
export default function Work({ data, isMobileView, onChatOpenChange }) {
  const { openOrders, followupsByOrder, config, loading, error, now } = data
  const [queue, setQueue] = useState(null)
  const [selected, setSelected] = useState(null) // { conversationId, orderId }
  const [search, setSearch] = useState('')
  const [showOld, setShowOld] = useState(false)

  const byQueue = useMemo(() => {
    const map = Object.fromEntries(QUEUES.map((q) => [q.id, []]))
    for (const o of openOrders) {
      const q = workQueue(o, followupsByOrder.get(o.id), now)
      if (q && map[q]) map[q].push(o)
    }
    for (const id of Object.keys(map)) {
      map[id].sort((a, b) => {
        if (id === 'due' || id === 'scheduled') {
          return Date.parse(followupsByOrder.get(a.id)?.due_at) - Date.parse(followupsByOrder.get(b.id)?.due_at)
        }
        return Date.parse(a.order_created_at) - Date.parse(b.order_created_at) // oldest first
      })
    }
    return map
  }, [openOrders, followupsByOrder, now])

  // Start on the first list that has work in it.
  const active = queue || ACTION_QUEUES.find((id) => byQueue[id].length) || 'check'
  useEffect(() => { setShowOld(false) }, [active])

  useEffect(() => { onChatOpenChange?.(!!selected) }, [selected, onChatOpenChange])
  useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange])

  const q = search.trim().toLowerCase()
  const matches = (o) => !q || (o.customer_name || '').toLowerCase().includes(q)
    || (o.phone || '').includes(q) || (o.order_number || '').toLowerCase().includes(q)
  const list = byQueue[active].filter(matches)
  const recent = list.filter((o) => ageDays(o.order_created_at, now) <= OLD_AFTER_DAYS || active === 'ready')
  const older = list.filter((o) => !recent.includes(o))
  const meta = QUEUES.find((x) => x.id === active)
  const todoTotal = ACTION_QUEUES.reduce((n, id) => n + byQueue[id].length, 0)

  const open = (o) => setSelected({ conversationId: o.conversation_id || null, orderId: o.id })
  const pane = selected && (
    <OrderChatPane selected={selected} data={data} isMobileView={isMobileView} onClose={() => setSelected(null)} />
  )
  if (isMobileView && pane) return pane

  return (
    <div className={`orders-layout ${pane ? 'has-chat' : ''}`}>
      <div className="today orders-page work-page">
        <div className="td-top">
          <div>
            <h1>My work</h1>
            <div className="td-sub">
              {loading ? 'Loading…' : todoTotal === 0 ? 'All clear 🎉' : `${todoTotal} order${todoTotal === 1 ? '' : 's'} need action`}
              {' · '}{byQueue.ready.length} ready to book
            </div>
          </div>
        </div>

        {config && config.shopify_connected === false && (
          <div className="td-error">Shopify isn't connected yet — READY tags and address changes won't reach Shopify. Tell an admin.</div>
        )}
        {error && <div className="td-error">{error}</div>}

        <div className="wk-steps" role="tablist" aria-label="Work lists">
          {QUEUES.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={active === x.id}
              className={`wk-step wk-tone-${x.tone} ${active === x.id ? 'is-active' : ''} ${byQueue[x.id].length ? '' : 'is-empty'}`}
              onClick={() => setQueue(x.id)}>
              <span className="wk-step-num">{x.step || ''}</span>
              <span className="wk-step-label">{x.label}</span>
              <span className="wk-step-count">{byQueue[x.id].length}</span>
            </button>
          ))}
        </div>

        <div className="wk-head">
          <div>
            <h2>{meta.label}</h2>
            <div className="td-sub">{meta.hint}</div>
          </div>
          <input className="op-search wk-search" type="search" placeholder="Search name, phone or order" value={search}
            onChange={(e) => setSearch(e.target.value)} />
        </div>

        {active === 'ready' && (
          <div className="wk-book">
            <strong>How to book:</strong> Shopify → Orders → saved view <em>“Ready to book”</em> (tag <code>{config?.ready_tag || 'READY'}</code> + Unfulfilled) → select all → PostEx → book.
            Shopify should show <strong>{byQueue.ready.length}</strong> order{byQueue.ready.length === 1 ? '' : 's'}. Then send the labels PDF to the team group.
          </div>
        )}

        {list.length === 0 ? (
          <div className="td-card"><div className="td-empty">{loading ? 'Loading…' : 'Nothing here. ✓'}</div></div>
        ) : (
          <section className="td-card">
            <div className="ol-rows">
              {recent.map((o) => (
                <WorkRow key={o.id} order={o} followup={followupsByOrder.get(o.id)} queue={active} now={now}
                  isOpen={selected?.orderId === o.id} onOpen={open} />
              ))}
            </div>
            {older.length > 0 && (
              <>
                <button type="button" className="wk-older" onClick={() => setShowOld((v) => !v)}>
                  {showOld ? '▾' : '▸'} Older than {OLD_AFTER_DAYS} days ({older.length})
                </button>
                {showOld && (
                  <div className="ol-rows">
                    {older.map((o) => (
                      <WorkRow key={o.id} order={o} followup={followupsByOrder.get(o.id)} queue={active} now={now}
                        isOpen={selected?.orderId === o.id} onOpen={open} />
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>
      {pane}
    </div>
  )
}

function WorkRow({ order, followup, queue, now, isOpen, onOpen }) {
  const flags = order.flags || []
  const status = []
  if (followup) {
    const due = Date.parse(followup.due_at)
    status.push(due <= now ? `⏰ Call due ${formatPkt(followup.due_at)}` : `Next call ${formatPkt(followup.due_at)}`)
  }
  if (order.call_attempts) status.push(`${order.call_attempts} call${order.call_attempts === 1 ? '' : 's'}`)
  if (order.payment_method === 'bank' && order.payment_status !== 'none') status.push(PAYMENT_LABELS[order.payment_status])
  if (queue === 'cancelled' && order.cancel_reason) status.push(order.cancel_reason)
  if (queue === 'ready' && order.ready_by) status.push(`READY by ${order.ready_by}`)
  for (const f of ['refused_before', 'not_on_whatsapp', 'wrong_number', 'shopify_sync_failed']) {
    if (flags.includes(f) && !(queue === 'notwa' && f === 'not_on_whatsapp')) status.push(`⚠ ${FLAG_LABELS[f]}`)
  }
  const go = () => onOpen(order)
  return (
    <div className={`ol-row wk-row ${isOpen ? 'is-open' : ''}`}>
      <div className="ol-main" role="button" tabIndex={0} onClick={go} onKeyDown={(e) => e.key === 'Enter' && go()}>
        <div className="ol-line1">
          <span className="td-name">{order.customer_name || 'Customer'}</span>
          <span className="td-order">{order.order_number}</span>
          {order.payment_method === 'bank' && <span className="td-flag td-flag-bank">Bank</span>}
          {order.imported && <span className="td-flag">Imported</span>}
          <span className="ol-spacer" />
          <span className="ol-amount">{money(order.total)}</span>
        </div>
        <div className="ol-line2">
          {[order.city, `${formatAge(order.order_created_at, now)} ago`, order.items_text].filter(Boolean).join(' · ')}
        </div>
        {SHOW_ADDRESS.includes(queue) && (
          <div className="wk-address">📍 {formatAddressLines(order.shipping_address).join(', ') || 'No address'}</div>
        )}
        {status.length > 0 && <div className="wk-status">{status.join(' · ')}</div>}
      </div>
      <div className="ol-actions">
        <button type="button" className="td-btn td-btn-primary" onClick={go}>Open</button>
        <a className="td-btn" href={`tel:${phoneForDialing(order.phone)}`} title="Call">📞</a>
        <a className="td-btn ol-wa" href={whatsappLink(order.phone)} target="_blank" rel="noreferrer" title="WhatsApp Business">💬</a>
      </div>
    </div>
  )
}
