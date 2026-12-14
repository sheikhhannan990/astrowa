import { useEffect, useMemo, useState } from 'react'
import OrderChatPane from '../components/OrderChatPane'
import FollowupTracker from '../components/FollowupTracker'
import {
  FOLLOWUP_STEPS, followupDueToday, orderBox, followupTriedToday, followupSummary, pktDate, formatPkt, money,
} from '../utils/workflow'
import './views.css'
import './followups.css'

const DAY = 86400000
const PERIODS = [
  { id: 'today', label: 'Today', days: 0 },
  { id: '7', label: 'Last 7 days', days: 7 },
  { id: '30', label: 'Last 30 days', days: 30 },
]
const TABS = [
  { id: 'open', label: 'Follow-up list', tone: 'warn' },
  { id: 'confirmed', label: 'Confirmed', tone: 'good' },
  { id: 'cancelled', label: 'Cancelled', tone: 'bad' },
  { id: 'no_response', label: 'Cancelled – no response', tone: 'bad' },
]

const dateOnly = (iso) => (iso ? formatPkt(iso).split(',')[0] : '—')
const daysTaken = (o) => {
  if (!o.followup_started_at || !o.followup_closed_at) return null
  const n = Math.round((Date.parse(pktDate(Date.parse(o.followup_closed_at))) - Date.parse(pktDate(Date.parse(o.followup_started_at)))) / DAY) + 1
  return `${n} day${n === 1 ? '' : 's'}`
}
const attempts = (o) => (o.followup_log || []).filter((e) => e.kind === 'call').length

// Admin: what the handler is doing with customers who didn't pick up.
export default function Followups({ data, isMobileView, onChatOpenChange }) {
  const { orders, now } = data
  const [tab, setTab] = useState('open')
  const [period, setPeriod] = useState('7')
  const [selected, setSelected] = useState(null)

  useEffect(() => { onChatOpenChange?.(!!selected) }, [selected, onChatOpenChange])
  useEffect(() => () => onChatOpenChange?.(false), [onChatOpenChange])

  const all = useMemo(() => orders.filter((o) => o.followup_state), [orders])
  const today = pktDate(now)

  // Today: what was on his list and how much is done.
  const todayStats = useMemo(() => {
    const open = all.filter((o) => o.followup_state === 'open' && orderBox(o) === 'followups')
    const left = open.filter((o) => followupDueToday(o, now))
    const doneToday = all.filter((o) => followupTriedToday(o, now))
    const byStep = [3, 2, 1].map((s) => ({ step: s, left: left.filter((o) => (o.followup_step || 1) === s).length }))
    return { left: left.length, done: doneToday.length, byStep }
  }, [all, now])

  // Closed follow-ups count by the day they finished, inside the period.
  const since = useMemo(() => {
    const p = PERIODS.find((x) => x.id === period)
    return p.days === 0 ? today : pktDate(now - (p.days - 1) * DAY)
  }, [period, now, today])
  const inPeriod = (o) => o.followup_closed_at && pktDate(Date.parse(o.followup_closed_at)) >= since

  const lists = useMemo(() => ({
    open: all.filter((o) => o.followup_state === 'open' && orderBox(o) === 'followups')
      .sort((a, b) => (b.followup_step || 1) - (a.followup_step || 1) || Date.parse(a.followup_started_at) - Date.parse(b.followup_started_at)),
    confirmed: all.filter((o) => o.followup_state === 'confirmed' && inPeriod(o)),
    cancelled: all.filter((o) => o.followup_state === 'cancelled' && inPeriod(o)),
    no_response: all.filter((o) => o.followup_state === 'no_response' && inPeriod(o)),
  }), [all, since]) // eslint-disable-line react-hooks/exhaustive-deps
  for (const k of ['confirmed', 'cancelled', 'no_response']) {
    lists[k].sort((a, b) => Date.parse(b.followup_closed_at) - Date.parse(a.followup_closed_at))
  }

  const finished = lists.confirmed.length + lists.cancelled.length + lists.no_response.length
  const recovery = finished ? Math.round((lists.confirmed.length / finished) * 100) : null
  const periodLabel = PERIODS.find((p) => p.id === period).label.toLowerCase()

  const open = (o) => setSelected({ conversationId: o.conversation_id || null, orderId: o.id })
  const pane = selected && (
    <OrderChatPane selected={selected} data={data} isMobileView={isMobileView} onClose={() => setSelected(null)} />
  )
  if (isMobileView && pane) return pane

  const rows = lists[tab]
  return (
    <div className={`orders-layout ${pane ? 'has-chat' : ''}`}>
      <div className="fu">
        <div className="fu-inner">
          <header className="fu-top">
            <div>
              <h1>Follow-ups</h1>
              <p className="fu-sub">Customers who didn't pick up: Day 1 two calls + WhatsApp, Day 2 one call, Day 3 last call.</p>
            </div>
            <div className="fu-period" role="group" aria-label="Period">
              {PERIODS.map((p) => (
                <button key={p.id} type="button" className={period === p.id ? 'is-on' : ''} onClick={() => setPeriod(p.id)}>{p.label}</button>
              ))}
            </div>
          </header>

          <section className="fu-today">
            <div className="fu-today-main">
              <span className="fu-today-label">Today</span>
              {todayStats.left === 0
                ? <strong className="fu-ok">All of today's follow-ups done ✓</strong>
                : <strong><span className="fu-hot">{todayStats.left}</span> still to call today</strong>}
              <span className="fu-muted">{todayStats.done} called today</span>
            </div>
            <div className="fu-today-steps">
              {todayStats.byStep.map((s) => (
                <span key={s.step} className={s.left ? 'has-left' : ''}>{FOLLOWUP_STEPS[s.step]}: <b>{s.left}</b> left</span>
              ))}
            </div>
          </section>

          <div className="fu-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
                className={`fu-tab fu-tone-${t.tone} ${tab === t.id ? 'is-on' : ''}`} onClick={() => setTab(t.id)}>
                <span className="fu-tab-count">{lists[t.id].length}</span>
                <span className="fu-tab-label">{t.label}</span>
                <span className="fu-tab-sub">{t.id === 'open' ? 'right now' : periodLabel}</span>
              </button>
            ))}
            <div className="fu-tab fu-rate" aria-label="Recovery rate">
              <span className="fu-tab-count">{recovery === null ? '—' : `${recovery}%`}</span>
              <span className="fu-tab-label">Recovered</span>
              <span className="fu-tab-sub">confirmed of finished, {periodLabel}</span>
            </div>
          </div>

          <section className="fu-table-card">
            {rows.length === 0 ? (
              <div className="fu-empty">{tab === 'open' ? 'Nobody in follow-up right now.' : `None ${periodLabel}.`}</div>
            ) : (
              <div className={`fu-table fu-table-${tab}`} role="table">
                <div className="fu-tr fu-th" role="row">
                  <span>Order</span>
                  <span>Customer</span>
                  {tab === 'open' ? <><span>Progress</span><span>Today</span><span>Started</span></>
                    : tab === 'confirmed' ? <><span>Attempts</span><span>Took</span><span>Confirmed</span></>
                      : tab === 'cancelled' ? <><span>Reason</span><span>Attempts</span><span>Cancelled</span></>
                        : <><span>Follow-ups done</span><span>Took</span><span>Cancelled</span></>}
                </div>
                {rows.map((o) => (
                  <div key={o.id} role="row" tabIndex={0} className={`fu-tr ${selected?.orderId === o.id ? 'is-open' : ''}`}
                    onClick={() => open(o)} onKeyDown={(e) => e.key === 'Enter' && open(o)}>
                    <span className="fu-cell-order"><strong>{o.order_number}</strong><small>{money(o.total)}</small></span>
                    <span className="fu-cell-cust"><strong>{o.customer_name || 'Customer'}</strong><small>{o.city || o.phone}</small></span>
                    {tab === 'open' && (
                      <>
                        <span><FollowupTracker order={o} /></span>
                        <span>{followupDueToday(o, now)
                          ? <em className={`fu-pill ${(o.followup_step || 1) === 3 ? 'is-bad' : 'is-warn'}`}>To call · {FOLLOWUP_STEPS[o.followup_step || 1]}</em>
                          : <em className="fu-pill is-good">Called today ✓</em>}</span>
                        <span className="fu-muted">{dateOnly(o.followup_started_at)}{o.followup_started_by ? ` · ${o.followup_started_by}` : ''}</span>
                      </>
                    )}
                    {tab === 'confirmed' && (
                      <>
                        <span>{attempts(o)} call{attempts(o) === 1 ? '' : 's'}</span>
                        <span>{daysTaken(o)}</span>
                        <span className="fu-muted">{dateOnly(o.followup_closed_at)}{o.followup_closed_by ? ` · ${o.followup_closed_by}` : ''}</span>
                      </>
                    )}
                    {tab === 'cancelled' && (
                      <>
                        <span>{o.cancel_reason || '—'}</span>
                        <span>{attempts(o)} call{attempts(o) === 1 ? '' : 's'}</span>
                        <span className="fu-muted">{dateOnly(o.followup_closed_at)}{o.followup_closed_by ? ` · ${o.followup_closed_by}` : ''}</span>
                      </>
                    )}
                    {tab === 'no_response' && (
                      <>
                        <span className="fu-summary">{followupSummary(o)}</span>
                        <span>{daysTaken(o)}</span>
                        <span className="fu-muted">{dateOnly(o.followup_closed_at)}{o.followup_closed_by ? ` · ${o.followup_closed_by}` : ''}</span>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
      {pane}
    </div>
  )
}
