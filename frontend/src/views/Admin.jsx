import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, fetchPaged, signedUrl } from '../utils/supabaseClient'
import { orderAction, importShopifyOrders, errorText } from '../utils/api'
import OrderChatPane from '../components/OrderChatPane'
import ConfirmDialog from '../components/ConfirmDialog'
import { useBoxes } from '../utils/boxes'
import {
  PAYMENT_LABELS, formatPkt, formatAge, money, startOfTodayPKT, formatAddressLines, pktDate, isLateStart,
  formatDuration, pendingType,
} from '../utils/workflow'
import './views.css'
import './work.css'
import './admin.css'

const DAY = 86400000
const NOT_PEOPLE = ['Customer', 'Shopify', 'System', 'Import', 'Rescheduled']
const KIND_LABELS = {
  call: 'Call', ready: 'READY', address: 'Address', payment: 'Bank', stage: 'Status', message: 'Message', note: 'Note',
  followup: 'Follow-up', flag: 'Flag', shopify: 'Shopify', cleared: 'Cleared', shift: 'Shift', archive: 'Archive',
  dispatch: 'Dispatch', booked_reply: 'Booked reply',
}
const LOG_TABS = [
  { id: 'feed', label: 'Everything' },
  { id: 'ready', label: 'READY', kinds: ['ready'] },
  { id: 'address', label: 'Address updates', kinds: ['address'] },
  { id: 'call', label: 'Calls', kinds: ['call'] },
  { id: 'followup', label: 'Follow-ups', match: (r) => r.kind === 'followup' || (r.kind === 'call' && r.meta?.followup_state) || /no response/i.test(r.summary || '') },
  { id: 'cancel', label: 'Cancellations', match: (r) => (r.kind === 'stage' && /cancel/i.test(r.summary || '')) || r.kind === 'dispatch' },
  { id: 'bank', label: 'Bank', kinds: ['payment'] },
  { id: 'booked', label: 'Booked' },
  { id: 'archive', label: 'Archive', kinds: ['archive', 'booked_reply'] },
  { id: 'shift', label: 'Shifts', kinds: ['shift'] },
]
const dayName = (ms) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Karachi' }).format(ms)
const time = (iso) => (iso ? formatPkt(iso, { noDate: true }) : '—')

// Admin home: is the handler working, what is in each box, and is anything slipping?
export default function Admin({ data, isMobileView, onChatOpenChange }) {
  const { orders, openOrders, config, now, shifts } = data
  const b = useBoxes(data)
  const [selected, setSelected] = useState(null)
  const [shots, setShots] = useState({})
  const [day, setDay] = useState('today')
  const [activity, setActivity] = useState([])
  const [person, setPerson] = useState(null)
  const [logTab, setLogTab] = useState('feed')
  const [openBox, setOpenBox] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const [importing, setImporting] = useState(false)

  useEffect(() => { onChatOpenChange?.(!!selected) }, [selected, onChatOpenChange])
  useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange])

  const dayStart = startOfTodayPKT(now).getTime() - (day === 'yesterday' ? DAY : 0)
  const loadActivity = useCallback(async () => {
    const start = startOfTodayPKT().getTime() - (day === 'yesterday' ? DAY : 0)
    const rows = await fetchPaged((a, z) => supabase.from('activity').select('*')
      .gte('created_at', new Date(start).toISOString()).lt('created_at', new Date(start + DAY).toISOString())
      .order('created_at', { ascending: false }).range(a, z), 8000)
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

  // ---------- the handler(s): whoever uses Start shift ----------
  const handlers = useMemo(() => {
    const map = new Map()
    for (const s of shifts) if (s.staff_id && !map.has(s.staff_id)) map.set(s.staff_id, s.staff_name)
    return [...map.entries()].map(([id, name]) => ({ id, name }))
  }, [shifts])
  const people = useMemo(() => {
    const names = new Map(handlers.map((h) => [h.name, h.id]))
    for (const r of activity) if (r.actor_name && !NOT_PEOPLE.includes(r.actor_name) && !names.has(r.actor_name)) names.set(r.actor_name, r.actor_id)
    return [...names.keys()]
  }, [handlers, activity])
  const who = person || handlers[0]?.name || null
  const mine = useMemo(() => activity.filter((r) => !who || r.actor_name === who), [activity, who])

  // ---------- today's numbers ----------
  const inDay = useCallback((iso) => iso && Date.parse(iso) >= dayStart && Date.parse(iso) < dayStart + DAY, [dayStart])
  const bookedRows = useMemo(() => orders.filter((o) => ['shipped', 'delivered', 'returned'].includes(o.stage) && !o.imported
    && inDay(o.stage_changed_at)).sort((x, y) => Date.parse(y.stage_changed_at) - Date.parse(x.stage_changed_at)), [orders, inDay])
  // Each number keeps the rows behind it, so clicking a card lists them.
  const stats = useMemo(() => {
    const cleared = mine.filter((r) => r.kind === 'cleared')
    const to = (box) => cleared.filter((r) => r.meta?.to === box).length
    const lists = {
      cleared: { label: 'Cleared from Pending', rows: cleared },
      ready: { label: 'Marked READY', rows: mine.filter((r) => r.kind === 'ready' && /^Marked/.test(r.summary || '')) },
      address: { label: 'Addresses updated', rows: mine.filter((r) => r.kind === 'address') },
      calls: { label: 'Calls logged', rows: mine.filter((r) => r.kind === 'call') },
      recovered: { label: 'Recovered from follow-ups', orders: orders.filter((o) => o.followup_state === 'confirmed' && inDay(o.followup_closed_at))
        .sort((x, y) => Date.parse(y.followup_closed_at) - Date.parse(x.followup_closed_at)), when: 'followup_closed_at', what: 'Confirmed after follow-up' },
      booked: { label: 'Booked (team)', orders: bookedRows, when: 'stage_changed_at', what: 'Booked' },
      cancelled: { label: 'Cancelled', rows: mine.filter((r) => r.kind === 'stage' && /cancel/i.test(r.summary || '')) },
      back: { label: 'Back from archive', rows: activity.filter((r) => r.kind === 'archive' && /back (from archive|to Pending)/i.test(r.summary || '')) },
    }
    const n = (k) => (lists[k].rows || lists[k].orders).length
    return {
      lists,
      cleared: n('cleared'),
      clearedSplit: { ready: to('ready'), followups: to('followups'), screenshot: to('screenshot'), cancelled: to('cancelled') },
      ready: n('ready'), address: n('address'), calls: n('calls'), cancelled: n('cancelled'),
      recovered: n('recovered'), back: n('back'), booked: n('booked'),
    }
  }, [mine, activity, orders, inDay, bookedRows])
  const [statOpen, setStatOpen] = useState(null)
  const shownStat = statOpen ? stats.lists[statOpen] : null
  const toggleStat = (key) => setStatOpen((cur) => (cur === key ? null : key))

  // ---------- attendance ----------
  const lastActiveBy = useMemo(() => {
    const map = {}
    for (const r of activity) if (r.actor_id && (!map[r.actor_id] || r.created_at > map[r.actor_id])) map[r.actor_id] = r.created_at
    return map
  }, [activity])
  const attendance = useMemo(() => {
    const rows = []
    for (let i = 0; i < 7; i += 1) {
      const date = pktDate(now - i * DAY)
      for (const h of handlers) {
        const list = shifts.filter((s) => s.staff_id === h.id && !s.note && pktDate(Date.parse(s.started_at)) === date)
          .sort((x, y) => Date.parse(x.started_at) - Date.parse(y.started_at))
        if (!list.length) { rows.push({ key: `${date}-${h.id}`, date, name: h.name, missing: true }); continue }
        const first = list[0]
        const last = list[list.length - 1]
        const ms = list.reduce((sum, s) => sum + ((s.ended_at ? Date.parse(s.ended_at) : (date === pktDate(now) ? now : Date.parse(s.started_at))) - Date.parse(s.started_at)), 0)
        rows.push({ key: `${date}-${h.id}`, date, name: h.name, started: first.started_at, ended: last.ended_at, auto: last.ended_auto,
          open: !last.ended_at, ms, left: last.summary?.pending })
      }
    }
    return rows
  }, [shifts, handlers, now])

  // ---------- warnings ----------
  const warnings = useMemo(() => {
    const older = (iso, ms) => iso && now - Date.parse(iso) > ms
    const lastEnded = shifts.find((s) => s.ended_at && s.summary)
    const list = [
      { id: 'pull', label: 'Cancelled after booking, not pulled', hint: 'Must be 0 before the courier scans', orders: b.toPull, bad: true },
      { id: 'untouched', label: 'In Pending 24h+ without a call', orders: b.pending.filter((o) => pendingType(o) !== 'confirmed' && pendingType(o) !== 'booked_reply' && !o.call_attempts && older(o.back_from_archive_at || o.order_created_at, DAY)) },
      { id: 'skipped', label: 'Follow-ups not called for 2+ days', orders: b.followups.filter((o) => o.followup_last_try_on && o.followup_last_try_on < pktDate(now - DAY)) },
      { id: 'notready', label: 'Confirmed but not READY for 24h+', orders: b.pending.filter((o) => pendingType(o) === 'confirmed' && older(o.stage_changed_at || o.order_created_at, DAY)) },
      { id: 'notbooked', label: 'READY but not booked for 24h+', orders: b.ready.filter((o) => older(o.ready_at, DAY)) },
      { id: 'check', label: 'Customer cancellations not checked (24h+)', orders: b.toCheck.filter((o) => older(o.stage_changed_at, DAY)) },
      { id: 'shopify', label: 'Shopify not updated', hint: 'A READY tag or address change failed', orders: openOrders.filter((o) => (o.flags || []).includes('shopify_sync_failed')) },
    ]
    return { list, leftAtEnd: lastEnded ? lastEnded.summary.pending || 0 : null, lastEnded }
  }, [b, openOrders, shifts, now])

  // ---------- payments ----------
  const toVerify = b.screenshot
  const bankPending = useMemo(() => b.pending.filter((o) => pendingType(o) === 'bank'), [b])
  const verifyIds = toVerify.map((o) => o.id).join(',')
  useEffect(() => {
    if (!verifyIds) { setShots({}); return undefined }
    let cancelled = false
    supabase.from('payment_screenshots').select('*').in('order_id', verifyIds.split(',')).order('created_at')
      .then(({ data: rows }) => {
        if (cancelled) return
        const map = {}
        for (const r of rows || []) (map[r.order_id] = map[r.order_id] || []).push(r)
        setShots(map)
      })
    return () => { cancelled = true }
  }, [verifyIds])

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
  const pane = selected && <OrderChatPane selected={selected} data={data} isMobileView={isMobileView} onClose={() => setSelected(null)} />
  if (isMobileView && pane) return pane
  const discount = Number(config?.bank_deposit_discount || 0)

  const boxTiles = [
    { id: 'pending', label: 'Pending', value: b.pending.length, detail: `${b.pendingNew.length} new · ${b.pendingEarlier.length} from earlier`, orders: b.pending, tone: 'main' },
    { id: 'followups', label: 'Follow-ups', value: b.followups.length, detail: `${b.followupsDue.length} to call today · ${b.followupsDoneToday.length} called`, orders: b.followups, tone: 'warn' },
    { id: 'ready', label: 'Ready to book', value: b.ready.length, detail: 'Same as Shopify “Ready to book”', orders: b.ready, tone: 'ready' },
    { id: 'screenshot', label: 'Screenshot received', value: b.screenshot.length, detail: 'Waiting for you', orders: b.screenshot, tone: 'bank' },
    { id: 'cancelled', label: 'Cancelled', value: b.toPull.length + b.toCheck.length, detail: `${b.toPull.length} to pull · ${b.toCheck.length} to check · ${b.cancelledToday.length} today`, orders: [...b.toPull, ...b.toCheck, ...b.cancelledToday.filter((o) => o.pull_status !== 'to_pull' && !o.cancel_review_needed)], tone: b.toPull.length ? 'bad' : 'quiet' },
    { id: 'archive', label: 'Archive', value: b.archive.length, detail: 'Returns on customer reply', orders: b.archive, tone: 'quiet' },
  ]
  const shownBox = boxTiles.find((t) => t.id === openBox)

  const logRows = (() => {
    const tab = LOG_TABS.find((t) => t.id === logTab)
    if (logTab === 'booked') return null
    const base = person ? activity.filter((r) => r.actor_name === person) : activity
    if (logTab === 'feed') return base.filter((r) => r.kind !== 'cleared')
    return base.filter((r) => (tab.kinds ? tab.kinds.includes(r.kind) : tab.match(r)))
  })()
  const tabCount = (t) => {
    if (t.id === 'booked') return bookedRows.length
    const base = person ? activity.filter((r) => r.actor_name === person) : activity
    if (t.id === 'feed') return base.filter((r) => r.kind !== 'cleared').length
    return base.filter((r) => (t.kinds ? t.kinds.includes(r.kind) : t.match(r))).length
  }

  return (
    <div className={`orders-layout ${pane ? 'has-chat' : ''}`}>
      <div className="today orders-page admin-page">
        <div className="td-top">
          <div>
            <h1>Admin</h1>
            <div className="td-sub">Is the work getting done · what is in each box · is anything slipping</div>
          </div>
        </div>

        {message && <div className={message.tone === 'ok' ? 'td-ok' : 'td-error'}>{message.text}</div>}
        {config && config.shopify_connected === false && (
          <div className="td-error">Shopify isn't connected yet: add the Shopify app's Client ID and Client secret on the server.</div>
        )}

        {/* ---------- Handler status ---------- */}
        <div className="ad-status-row">
          {handlers.length === 0 && <div className="ad-status">No shifts yet. They appear when the handler presses Start shift.</div>}
          {handlers.map((h) => {
            const today = shifts.filter((s) => s.staff_id === h.id && !s.note && pktDate(Date.parse(s.started_at)) === pktDate(now))
              .sort((x, y) => Date.parse(x.started_at) - Date.parse(y.started_at))
            const first = today[0]
            const last = today[today.length - 1]
            const lastActive = lastActiveBy[h.id]
            return (
              <div key={h.id} className={`ad-status ${last && !last.ended_at ? 'is-on' : ''}`}>
                <span className="ad-status-dot" aria-hidden />
                <div>
                  <strong>{h.name}</strong>
                  {!first ? <span className="ad-late">Not started today</span> : (
                    <span>
                      Started <b className={isLateStart(first.started_at) ? 'ad-late' : ''}>{time(first.started_at)}</b>
                      {isLateStart(first.started_at) && <span className="ad-late"> (late)</span>}
                      {last.ended_at ? <> · ended {time(last.ended_at)}</> : <> · on shift</>}
                      {lastActive && day === 'today' && <> · last active {formatAge(lastActive, now)} ago</>}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {/* ---------- Boxes right now ---------- */}
        <section className="td-card">
          <header className="td-card-head"><h3>Boxes right now</h3><span className="td-card-spacer" /><span className="td-small">Click a box to see its orders</span></header>
          <div className="ad-boxes">
            {boxTiles.map((t) => (
              <button key={t.id} type="button" className={`ad-box wk-tone-${t.tone} ${openBox === t.id ? 'is-active' : ''}`}
                onClick={() => setOpenBox(openBox === t.id ? null : t.id)}>
                <span className="ad-box-label">{t.label}</span>
                <span className="ad-box-value">{t.value}</span>
                <span className="ad-box-detail">{t.detail}</span>
              </button>
            ))}
          </div>
          {shownBox && (
            <div className="ad-box-orders">
              {shownBox.orders.length === 0 ? <span className="td-small">Empty.</span> : (
                <OrderChips orders={shownBox.orders} now={now} onOpen={open} limit={80} />
              )}
            </div>
          )}
        </section>

        {/* ---------- Today by the handler ---------- */}
        <section className="td-card">
          <header className="td-card-head">
            <h3>{day === 'today' ? 'Today' : 'Yesterday'} by</h3>
            <div className="ad-people-pills">
              {people.map((n) => (
                <button key={n} type="button" className={`td-pill ${who === n ? 'is-active' : ''}`} onClick={() => setPerson(n)}>{n}</button>
              ))}
            </div>
            <span className="td-card-spacer" />
            {['today', 'yesterday'].map((d) => (
              <button key={d} type="button" className={`td-pill ${day === d ? 'is-active' : ''}`} onClick={() => setDay(d)}>
                {d === 'today' ? 'Today' : 'Yesterday'}
              </button>
            ))}
          </header>
          <div className="ad-stats">
            {[
              ['cleared', stats.cleared, 'Cleared from Pending', { wide: true, detail: `READY ${stats.clearedSplit.ready} · Follow-ups ${stats.clearedSplit.followups} · Screenshot ${stats.clearedSplit.screenshot} · Cancelled ${stats.clearedSplit.cancelled}` }],
              ['ready', stats.ready, 'Marked READY'],
              ['address', stats.address, 'Addresses updated'],
              ['calls', stats.calls, 'Calls logged'],
              ['recovered', stats.recovered, 'Recovered from follow-ups', { tone: 'good' }],
              ['booked', stats.booked, 'Booked (team)'],
              ['cancelled', stats.cancelled, 'Cancelled'],
              ['back', stats.back, 'Back from archive'],
            ].map(([key, value, label, extra = {}]) => (
              <Stat key={key} value={value} label={label} {...extra} active={statOpen === key} onClick={() => toggleStat(key)} />
            ))}
          </div>
          {shownStat && (
            <div className="ad-drill">
              <div className="ad-drill-head">
                <strong>{shownStat.label}</strong>
                <span className="td-small">{(shownStat.rows || shownStat.orders).length} · {day === 'today' ? 'today' : 'yesterday'}{shownStat.rows && who ? ` · ${who}` : ''}</span>
                <span className="td-card-spacer" />
                <button type="button" className="td-pill" onClick={() => setStatOpen(null)}>Close ✕</button>
              </div>
              {(shownStat.rows || shownStat.orders).length === 0 ? <div className="td-empty">Nothing yet.</div> : (
                <div className="ac-log ad-drill-list">
                  {shownStat.rows ? shownStat.rows.map((r) => (
                    <LogRow key={r.id} r={r} orders={orders} onOpen={open} onOpenChat={(cid) => setSelected({ conversationId: cid, orderId: null })} />
                  )) : shownStat.orders.map((o) => (
                    <button key={o.id} type="button" className="ac-entry" onClick={() => open(o)}>
                      <span className="ac-time">{time(o[shownStat.when])}</span>
                      <span className="ac-actor">{o.order_number}</span>
                      <span className="ac-kind">{shownStat.what}</span>
                      <span className="ac-summary">{o.customer_name} · {o.city || ''}{o.tracking_number ? ` · ${o.tracking_number}` : ''}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* ---------- Warnings ---------- */}
        <section className="td-card">
          <header className="td-card-head"><h3>Warnings</h3><span className="td-small">each should be 0</span></header>
          <div className="ad-warn-list">
            {warnings.leftAtEnd !== null && (
              <div className={`ad-warn ${warnings.leftAtEnd ? 'is-on' : ''}`}>
                <span className="ad-warn-n">{warnings.leftAtEnd}</span>
                <div><strong>Left in Pending at the last End shift</strong>
                  <span className="td-small"> · {warnings.lastEnded.staff_name}, {dayName(Date.parse(warnings.lastEnded.ended_at))} {time(warnings.lastEnded.ended_at)}</span></div>
              </div>
            )}
            {warnings.list.map((w) => (
              <div key={w.id} className={`ad-warn ${w.orders.length ? (w.bad ? 'is-bad' : 'is-on') : ''}`}>
                <span className="ad-warn-n">{w.orders.length}</span>
                <div>
                  <strong>{w.label}</strong>{w.hint && <span className="td-small"> · {w.hint}</span>}
                  {w.orders.length > 0 && <OrderChips orders={w.orders} now={now} onOpen={open} limit={30} />}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ---------- Verify payments ---------- */}
        <section className="td-card">
          <header className="td-card-head"><h3>Verify payments</h3><span className="td-count">{toVerify.length}</span></header>
          {toVerify.length === 0 ? <div className="td-empty">No screenshots waiting.</div> : (
            <div className="ol-rows">
              {toVerify.map((o) => (
                <PaymentRow key={o.id} order={o} shots={shots[o.id] || []} discount={discount} busy={busy} now={now}
                  onOpen={() => open(o)} onPaid={() => setConfirm({ kind: 'paid', order: o })}
                  onNotReceived={() => setConfirm({ kind: 'not_received', order: o })} />
              ))}
            </div>
          )}
          {bankPending.length > 0 && (
            <details className="ad-details">
              <summary>Bank orders still in Pending ({bankPending.length}) · saw a payment in the chat? Mark it paid here</summary>
              <div className="ol-rows">
                {bankPending.map((o) => (
                  <PaymentRow key={o.id} order={o} shots={[]} discount={discount} busy={busy} now={now}
                    onOpen={() => open(o)} onPaid={() => setConfirm({ kind: 'paid', order: o })} />
                ))}
              </div>
            </details>
          )}
        </section>

        {/* ---------- Attendance ---------- */}
        <section className="td-card">
          <header className="td-card-head"><h3>Attendance</h3><span className="td-small">shift 11:00 am – 7:00 pm · a start after 11:15 is late</span></header>
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead><tr><th>Day</th><th>Who</th><th>Started</th><th>Ended</th><th>Hours</th><th>Left in Pending</th></tr></thead>
              <tbody>
                {attendance.map((r) => (
                  <tr key={r.key} className={r.missing ? 'is-missing' : ''}>
                    <td>{dayName(Date.parse(`${r.date}T12:00:00+05:00`))}</td>
                    <td>{r.name}</td>
                    {r.missing ? <td colSpan={4} className="td-small">No shift</td> : (
                      <>
                        <td className={isLateStart(r.started) ? 'ad-late' : ''}>{time(r.started)}</td>
                        <td>{r.open ? <span className="ad-on">on shift</span> : <>{time(r.ended)}{r.auto && <span className="td-small"> (auto)</span>}</>}</td>
                        <td>{formatDuration(r.ms)}</td>
                        <td>{r.left ?? '—'}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* ---------- Activity logs ---------- */}
        <section className="td-card">
          <header className="td-card-head">
            <h3>Activity log · {day === 'today' ? 'today' : 'yesterday'}</h3>
            <span className="td-card-spacer" />
            {person && <button type="button" className="td-pill is-active" onClick={() => setPerson(null)}>{person} ✕</button>}
          </header>
          <div className="ad-log-tabs">
            {LOG_TABS.map((t) => (
              <button key={t.id} type="button" className={`wk-chip ${logTab === t.id ? 'is-active' : ''}`} onClick={() => setLogTab(t.id)}>
                {t.label} <b>{tabCount(t)}</b>
              </button>
            ))}
          </div>
          {logTab === 'booked' ? (
            bookedRows.length === 0 ? <div className="td-empty">Nothing booked.</div> : (
              <div className="ac-log">
                {bookedRows.map((o) => (
                  <button key={o.id} type="button" className="ac-entry" onClick={() => open(o)}>
                    <span className="ac-time">{time(o.stage_changed_at)}</span>
                    <span className="ac-actor">{o.order_number}</span>
                    <span className="ac-kind">Booked</span>
                    <span className="ac-summary">{o.customer_name} · {o.city || ''} · {o.tracking_number || 'no tracking yet'}</span>
                  </button>
                ))}
              </div>
            )
          ) : logRows.length === 0 ? <div className="td-empty">Nothing here.</div> : (
            <div className="ac-log">
              {logRows.slice(0, 500).map((r) => (
                <LogRow key={r.id} r={r} orders={orders} onOpen={open} onOpenChat={(cid) => setSelected({ conversationId: cid, orderId: null })} />
              ))}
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
            if (await runAction(confirm.order, 'payment_not_received', {}, `${confirm.order.order_number} sent back to Pending.`)) setConfirm(null)
          }}>
          <p>{confirm.order.order_number} goes back to Pending so the handler tells the customer and offers COD.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

const CLEARED_TO = { ready: 'READY', followups: 'Follow-ups', screenshot: 'Screenshot', cancelled: 'Cancelled', closed: 'Closed' }

// One activity entry; click opens the order (or the chat).
function LogRow({ r, orders, onOpen, onOpenChat }) {
  const order = r.order_id ? orders.find((o) => o.id === r.order_id) : null
  const target = order ? () => onOpen(order) : r.conversation_id ? () => onOpenChat(r.conversation_id) : null
  const kindLabel = r.kind === 'cleared' && r.meta?.to ? `→ ${CLEARED_TO[r.meta.to] || r.meta.to}` : (KIND_LABELS[r.kind] || r.kind)
  return (
    <button type="button" className="ac-entry" disabled={!target} onClick={target || undefined}>
      <span className="ac-time">{time(r.created_at)}</span>
      <span className="ac-actor">{r.actor_name || 'System'}</span>
      <span className={`ac-kind ac-kind-${r.kind}`}>{kindLabel}</span>
      {r.kind === 'address' && (r.meta?.new || r.meta?.changes) ? (
        <span className="ac-summary ac-addr">
          <span className="ac-addr-title">{(r.summary || '').replace(/^Updated address for /, 'Address · ')}</span>
          <span className="ac-addr-line"><em>Before</em>{r.meta.old || 'not recorded'}</span>
          <span className="ac-addr-line is-new"><em>After</em>{r.meta.new || Object.values(r.meta.changes || {}).filter(Boolean).join(', ')}</span>
        </span>
      ) : <span className="ac-summary">{r.kind === 'cleared' ? (r.summary || '').replace(/ → .*$/, '') : r.summary}</span>}
    </button>
  )
}

function Stat({ value, label, detail, tone, wide, onClick, active }) {
  return (
    <button type="button" className={`ad-stat ${wide ? 'is-wide' : ''} ${tone ? `is-${tone}` : ''} ${active ? 'is-active' : ''}`} onClick={onClick} disabled={!onClick}>
      <span className="ad-stat-value">{value}</span>
      <span className="ad-stat-label">{label}</span>
      {detail && <span className="ad-stat-detail">{detail}</span>}
    </button>
  )
}

function OrderChips({ orders, now, onOpen, limit = 40 }) {
  return (
    <div className="ad-chips">
      {orders.slice(0, limit).map((o) => (
        <button key={o.id} type="button" className="ad-chip" onClick={() => onOpen(o)}
          title={`${o.customer_name || ''} · ${formatPkt(o.order_created_at)}`}>
          {o.order_number} <span className="td-small">{formatAge(o.order_created_at, now)}</span>
        </button>
      ))}
      {orders.length > limit && <span className="td-small">+{orders.length - limit} more</span>}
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
