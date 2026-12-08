import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, fetchPaged, signedUrl } from '../utils/supabaseClient'
import { orderAction, importShopifyOrders, errorText } from '../utils/api'
import OrderChatPane from '../components/OrderChatPane'
import ConfirmDialog from '../components/ConfirmDialog'
import {
  PAYMENT_LABELS, formatPkt, formatAge, money, startOfTodayPKT, formatAddressLines, workQueue, isOldForWork, ACTIVE_DAYS,
} from '../utils/workflow'
import './views.css'
import './work.css'
import './admin.css'

const DAY = 86400000
const KIND_LABELS = {
  call: 'Calls', ready: 'READY', address: 'Addresses', payment: 'Payments', stage: 'Status changes',
  message: 'Messages', note: 'Notes', followup: 'Reminders', flag: 'Flags', shopify: 'Shopify issues',
}

// Admin: verify bank payments, see what the handler did, and catch orders
// that are slipping through.
export default function Admin({ data, isMobileView, onChatOpenChange }) {
  const { openOrders, followupsByOrder, config, now } = data
  const [selected, setSelected] = useState(null)
  const [shots, setShots] = useState({}) // order_id -> [screenshot rows]
  const [day, setDay] = useState('today')
  const [activity, setActivity] = useState([])
  const [actor, setActor] = useState('all')
  const [confirm, setConfirm] = useState(null) // { kind, order }
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null) // { tone, text }
  const [importing, setImporting] = useState(false)

  useEffect(() => { onChatOpenChange?.(!!selected) }, [selected, onChatOpenChange])
  useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange])

  const toVerify = useMemo(() => openOrders
    .filter((o) => o.payment_method === 'bank' && o.payment_status === 'screenshot_received' && o.stage === 'pending')
    .sort((a, b) => Date.parse(a.order_created_at) - Date.parse(b.order_created_at)), [openOrders])
  const bankPending = useMemo(() => openOrders
    .filter((o) => o.payment_method === 'bank' && ['bank_pending', 'not_received'].includes(o.payment_status) && o.stage === 'pending')
    .sort((a, b) => Date.parse(b.order_created_at) - Date.parse(a.order_created_at)), [openOrders])

  // Screenshots for the orders waiting to be verified.
  const verifyIds = toVerify.map((o) => o.id).join(',')
  useEffect(() => {
    if (!verifyIds) { setShots({}); return undefined }
    let cancelled = false
    supabase.from('payment_screenshots').select('*').in('order_id', verifyIds.split(','))
      .order('created_at').then(({ data: rows }) => {
        if (cancelled) return
        const map = {}
        for (const r of rows || []) (map[r.order_id] = map[r.order_id] || []).push(r)
        setShots(map)
      })
    return () => { cancelled = true }
  }, [verifyIds])

  // Activity for the chosen day.
  const loadActivity = useCallback(async () => {
    const start = startOfTodayPKT().getTime() - (day === 'yesterday' ? DAY : 0)
    const rows = await fetchPaged((a, b) => supabase.from('activity').select('*')
      .gte('created_at', new Date(start).toISOString())
      .lt('created_at', new Date(start + DAY).toISOString())
      .order('created_at', { ascending: false }).range(a, b), 5000)
    setActivity(rows)
  }, [day])
  useEffect(() => {
    loadActivity().catch(() => {})
    const channel = supabase.channel(`admin-activity-${day}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activity' }, (p) => {
        if (day === 'today') setActivity((prev) => (prev.some((r) => r.id === p.new.id) ? prev : [p.new, ...prev]))
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [day, loadActivity])

  const people = useMemo(() => {
    const map = new Map()
    for (const r of activity) {
      const name = r.actor_name || 'System'
      if (['Customer', 'Shopify', 'System', 'Import'].includes(name)) continue
      const p = map.get(name) || { name, total: 0, kinds: {}, first: r.created_at, last: r.created_at }
      p.total += 1
      p.kinds[r.kind] = (p.kinds[r.kind] || 0) + 1
      if (r.created_at < p.first) p.first = r.created_at
      if (r.created_at > p.last) p.last = r.created_at
      map.set(name, p)
    }
    return [...map.values()].sort((a, b) => b.total - a.total)
  }, [activity])
  const shownActivity = actor === 'all' ? activity : activity.filter((r) => (r.actor_name || 'System') === actor)

  // Orders slipping through.
  const flags = useMemo(() => {
    const older = (iso, ms) => iso && now - Date.parse(iso) > ms
    const groups = {
      untouched: { label: 'Not contacted for 24h+', hint: 'No call, note or follow-up yet', orders: [] },
      overdue: { label: 'Follow-ups overdue 2h+', hint: 'Scheduled call not made', orders: [] },
      cancelled: { label: 'Cancellations not checked (24h+)', hint: 'Could be mistakes', orders: [] },
      notready: { label: 'Confirmed but not READY (24h+)', hint: 'Address not checked', orders: [] },
      notbooked: { label: 'READY but not booked (24h+)', hint: 'Check Shopify booking', orders: [] },
      shopify: { label: 'Shopify not updated', hint: 'A READY tag change failed — fix in Shopify', orders: [] },
      unreachable: { label: 'Unreachable', hint: 'Decide: cancel or keep', orders: [] },
      old: { label: `Older open orders (${ACTIVE_DAYS}+ days)`, hint: 'Hidden from My work. Cancel the dead ones, or mark READY if they still need booking', orders: [] },
    }
    for (const o of openOrders) {
      const f = followupsByOrder.get(o.id)
      const q = workQueue(o, f, now)
      if (isOldForWork(o, q, now)) { groups.old.orders.push(o); continue }
      if ((o.flags || []).includes('shopify_sync_failed')) groups.shopify.orders.push(o)
      if (q === 'unreachable') groups.unreachable.orders.push(o)
      if (q === 'due' && older(f?.due_at, 2 * 3600000)) groups.overdue.orders.push(o)
      if (q === 'cancelled' && older(o.stage_changed_at || o.order_created_at, DAY)) groups.cancelled.orders.push(o)
      if (q === 'check' && older(o.stage_changed_at || o.order_created_at, DAY)) groups.notready.orders.push(o)
      if (q === 'ready' && older(o.ready_at, DAY)) groups.notbooked.orders.push(o)
      if (['pending', 'notwa', 'bank'].includes(q) && !o.call_attempts && older(o.order_created_at, DAY)) {
        groups.untouched.orders.push(o)
      }
    }
    return Object.entries(groups).filter(([, g]) => g.orders.length)
  }, [openOrders, followupsByOrder, now])

  const handlerLast = people.find((p) => p.name !== 'System')?.last
  const readyCount = openOrders.filter((o) => o.ready && o.stage === 'confirmed').length
  const overdueCount = flags.find(([k]) => k === 'overdue')?.[1].orders.length || 0
  const untouchedCount = flags.find(([k]) => k === 'untouched')?.[1].orders.length || 0

  async function runAction(order, action, body, okText) {
    setBusy(true)
    setMessage(null)
    try {
      const res = await orderAction(order.id, action, body)
      if (res.order) data.upsertOrder(res.order)
      setMessage(res.warning ? { tone: 'error', text: res.warning } : { tone: 'ok', text: okText })
      return true
    } catch (err) {
      setMessage({ tone: 'error', text: `${order.order_number}: ${errorText(err)}` })
      return false
    } finally {
      setBusy(false)
    }
  }

  async function runImport() {
    setImporting(true)
    setMessage(null)
    try {
      const res = await importShopifyOrders(30)
      setMessage({ tone: 'ok', text: `Imported ${res.added} missing order${res.added === 1 ? '' : 's'} from Shopify (${res.already_there} were already here).` })
      data.refreshAll({ silent: true })
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) })
    } finally {
      setImporting(false)
    }
  }

  const open = (o) => setSelected({ conversationId: o.conversation_id || null, orderId: o.id })
  const pane = selected && (
    <OrderChatPane selected={selected} data={data} isMobileView={isMobileView} onClose={() => setSelected(null)} />
  )
  if (isMobileView && pane) return pane
  const discount = Number(config?.bank_deposit_discount || 0)

  return (
    <div className={`orders-layout ${pane ? 'has-chat' : ''}`}>
      <div className="today orders-page admin-page">
        <div className="td-top">
          <div>
            <h1>Admin</h1>
            <div className="td-sub">Verify payments · check the handler's work · catch stuck orders</div>
          </div>
        </div>

        {message && <div className={message.tone === 'ok' ? 'td-ok' : 'td-error'}>{message.text}</div>}
        {config && config.shopify_connected === false && (
          <div className="td-error">Shopify isn't connected yet: add the Shopify app's Client ID and Client secret on the server (see ROLLOUT.md, step 2).</div>
        )}

        <div className="td-kpis">
          <Kpi tone="warn" value={toVerify.length} label="Payments to verify" />
          <Kpi tone="bank" value={bankPending.length} label="Bank pending" />
          <Kpi tone="bad" value={overdueCount} label="Follow-ups overdue" />
          <Kpi tone="bad" value={untouchedCount} label="Not contacted 24h+" />
          <Kpi tone="good" value={readyCount} label="Ready to book" />
          <Kpi tone="neutral" value={handlerLast ? `${formatAge(handlerLast, now)} ago` : '—'} label="Last team activity" />
        </div>

        {/* ---------- Verify payments ---------- */}
        <section className="td-card">
          <header className="td-card-head"><h3>Verify payments</h3><span className="td-count">{toVerify.length}</span></header>
          {toVerify.length === 0 ? <div className="td-empty">No screenshots waiting.</div> : (
            <div className="ol-rows">
              {toVerify.map((o) => (
                <PaymentRow key={o.id} order={o} shots={shots[o.id] || []} discount={discount} busy={busy} now={now}
                  onOpen={() => open(o)}
                  onPaid={() => setConfirm({ kind: 'paid', order: o })}
                  onNotReceived={() => setConfirm({ kind: 'not_received', order: o })} />
              ))}
            </div>
          )}
        </section>

        <section className="td-card">
          <header className="td-card-head">
            <h3>Bank pending</h3><span className="td-count">{bankPending.length}</span>
            <span className="td-card-spacer" />
            <span className="td-small">Saw their payment in the chat? Mark it paid here. Leave the rest for the handler.</span>
          </header>
          {bankPending.length === 0 ? <div className="td-empty">None.</div> : (
            <div className="ol-rows">
              {bankPending.map((o) => (
                <PaymentRow key={o.id} order={o} shots={[]} discount={discount} busy={busy} now={now}
                  onOpen={() => open(o)} onPaid={() => setConfirm({ kind: 'paid', order: o })} />
              ))}
            </div>
          )}
        </section>

        {/* ---------- Stuck orders ---------- */}
        <section className="td-card">
          <header className="td-card-head"><h3>Needs attention</h3>
            <span className="td-count">{flags.reduce((n, [, g]) => n + g.orders.length, 0)}</span></header>
          {flags.length === 0 ? <div className="td-empty">Nothing stuck. ✓</div> : flags.map(([key, g]) => (
            <div key={key} className="ad-flag-group">
              <div className="ad-flag-title"><strong>{g.label}</strong> <span className="td-small">· {g.hint}</span>
                <span className="td-count">{g.orders.length}</span></div>
              <div className="ad-chips">
                {g.orders.slice(0, 40).map((o) => (
                  <button key={o.id} type="button" className="ad-chip" onClick={() => open(o)}
                    title={`${o.customer_name || ''} · ${formatPkt(o.order_created_at)}`}>
                    {o.order_number} <span className="td-small">{formatAge(o.order_created_at, now)}</span>
                  </button>
                ))}
                {g.orders.length > 40 && <span className="td-small">+{g.orders.length - 40} more</span>}
              </div>
            </div>
          ))}
        </section>

        {/* ---------- What the team did ---------- */}
        <section className="td-card">
          <header className="td-card-head">
            <h3>Team activity</h3>
            <span className="td-card-spacer" />
            {['today', 'yesterday'].map((d) => (
              <button key={d} type="button" className={`td-pill ${day === d ? 'is-active' : ''}`} onClick={() => setDay(d)}>
                {d === 'today' ? 'Today' : 'Yesterday'}
              </button>
            ))}
          </header>
          {people.length > 0 && (
            <div className="ad-people">
              {people.map((p) => (
                <button key={p.name} type="button" className={`ad-person ${actor === p.name ? 'is-active' : ''}`}
                  onClick={() => setActor(actor === p.name ? 'all' : p.name)}>
                  <div className="ad-person-top"><strong>{p.name}</strong>
                    <span className="td-small">{formatPkt(p.first, { noDate: true })} – {formatPkt(p.last, { noDate: true })}</span></div>
                  <div className="ad-person-kinds">
                    {Object.entries(p.kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                      <span key={k} className="ad-kind">{KIND_LABELS[k] || k}: <strong>{n}</strong></span>
                    ))}
                  </div>
                </button>
              ))}
            </div>
          )}
          {shownActivity.length === 0 ? <div className="td-empty">No activity.</div> : (
            <div className="ac-log">
              {shownActivity.slice(0, 400).map((r) => {
                const order = r.order_id ? data.orders.find((o) => o.id === r.order_id) : null
                const target = order ? () => open(order)
                  : r.conversation_id ? () => setSelected({ conversationId: r.conversation_id, orderId: null }) : null
                return (
                  <button key={r.id} type="button" className="ac-entry" disabled={!target} onClick={target || undefined}>
                    <span className="ac-time">{formatPkt(r.created_at, { noDate: true })}</span>
                    <span className="ac-actor">{r.actor_name || 'System'}</span>
                    <span className={`ac-kind ac-kind-${r.kind}`}>{KIND_LABELS[r.kind] || r.kind}</span>
                    <span className="ac-summary">{r.summary}</span>
                  </button>
                )
              })}
            </div>
          )}
        </section>

        {/* ---------- Tools ---------- */}
        <section className="td-card">
          <header className="td-card-head"><h3>Tools</h3></header>
          <div className="ad-tools">
            <div>
              <strong>Import missing Shopify orders</strong>
              <div className="td-small">Adds orders from the last 30 days that the inbox never received (no WhatsApp messages are sent, nothing existing is changed).</div>
            </div>
            <button type="button" className="td-btn td-btn-primary" disabled={importing || !config?.shopify_connected} onClick={runImport}>
              {importing ? 'Importing…' : 'Import last 30 days'}
            </button>
          </div>
        </section>
      </div>
      {pane}

      {confirm?.kind === 'paid' && (
        <ConfirmDialog title={`Mark ${confirm.order.order_number} as PAID?`} confirmLabel="Yes, mark paid" busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            if (await runAction(confirm.order, 'mark_paid', {}, `${confirm.order.order_number} marked PAID and READY.`)) setConfirm(null)
          }}>
          <p><strong>{confirm.order.customer_name}</strong> · {money(confirm.order.total)}
            {discount > 0 && <> · expected transfer <strong>{money((confirm.order.total || 0) - discount)}</strong></>}</p>
          <p>Only confirm after you've seen this money in the bank. It will be marked <strong>paid in Shopify</strong>,
            get the <strong>READY</strong> tag, and ship with <strong>COD Rs 0</strong>.</p>
          <p>Address: {formatAddressLines(confirm.order.shipping_address).join(', ') || '—'}</p>
        </ConfirmDialog>
      )}
      {confirm?.kind === 'not_received' && (
        <ConfirmDialog title="Payment not received?" confirmLabel="Not received" danger busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            if (await runAction(confirm.order, 'payment_not_received', {}, `${confirm.order.order_number} sent back to the handler.`)) setConfirm(null)
          }}>
          <p>{confirm.order.order_number} goes back to the handler to tell the customer and offer COD.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

function Kpi({ tone, value, label }) {
  return (
    <div className={`td-kpi td-tone-${tone} ad-kpi`}>
      <span className="td-kpi-value">{value}</span>
      <span className="td-kpi-label">{label}</span>
    </div>
  )
}

function PaymentRow({ order, shots, discount, busy, now, onOpen, onPaid, onNotReceived }) {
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
  return (
    <div className="ol-row ad-pay-row">
      <div className="ol-main" role="button" tabIndex={0} onClick={onOpen} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
        <div className="ol-line1">
          <span className="td-name">{order.customer_name || 'Customer'}</span>
          <span className="td-order">{order.order_number}</span>
          <span className="ol-spacer" />
          <span className="ol-amount">{money(order.total)}</span>
        </div>
        <div className="ol-line2">
          {discount > 0 && <>Expected transfer <strong>{money((order.total || 0) - discount)}</strong> · </>}
          {formatAge(order.order_created_at, now)} ago · {PAYMENT_LABELS[order.payment_status]}
        </div>
        {shots.length > 0 ? (
          <div className="op-shots">
            {shots.map((s) => (
              <a key={s.id} className="op-shot" href={urls[s.id]} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
                title={`Uploaded by ${s.uploaded_by_name || '—'} · ${formatPkt(s.created_at)}`}>
                {s.mime_type === 'application/pdf' ? <span>📄 PDF</span> : urls[s.id] ? <img src={urls[s.id]} alt="Payment screenshot" /> : <span>…</span>}
              </a>
            ))}
          </div>
        ) : order.payment_status === 'screenshot_received' ? (
          <div className="wk-status">Screenshot is in the chat — open it to see.</div>
        ) : null}
      </div>
      <div className="ol-actions">
        <button type="button" className="td-btn" onClick={onOpen}>Open chat</button>
        <button type="button" className="td-btn td-btn-primary" disabled={busy} onClick={onPaid}>✓ Paid…</button>
        {onNotReceived && <button type="button" className="td-btn ad-btn-danger" disabled={busy} onClick={onNotReceived}>Not received</button>}
      </div>
    </div>
  )
}
