import { useMemo } from 'react'
import {
  orderBox, pendingType, lastShiftEnd, isNewOrder, followupDueToday, pktDate,
} from './workflow'

const DAY = 86400000
const byNewest = (a, b) => Date.parse(b.order_created_at) - Date.parse(a.order_created_at)

// The handler's boxes, shared by My work and the admin page.
export function computeBoxes({ orders, openOrders, shifts, now }) {
  const since = lastShiftEnd(shifts, now)
  const b = {
    since,
    pending: [], pendingNew: [], pendingEarlier: [],
    followups: [], followupsDue: [], followupsDoneToday: [],
    ready: [], screenshot: [], archive: [],
    toPull: [], toCheck: [], cancelledRecent: [], cancelledToday: [],
  }
  for (const o of openOrders) {
    const box = orderBox(o)
    if (box === 'pending') b.pending.push(o)
    else if (box === 'followups') b.followups.push(o)
    else if (box === 'ready') b.ready.push(o)
    else if (box === 'screenshot') b.screenshot.push(o)
    else if (box === 'archive') b.archive.push(o)
    if (o.pull_status === 'to_pull') b.toPull.push(o)
    else if (o.stage === 'cancelled' && o.cancel_review_needed) b.toCheck.push(o)
  }
  const todayStr = pktDate(now)
  for (const o of orders) {
    if (o.stage !== 'cancelled' || !o.stage_changed_at) continue
    if (now - Date.parse(o.stage_changed_at) <= 7 * DAY && o.pull_status !== 'to_pull' && !o.cancel_review_needed) {
      b.cancelledRecent.push(o)
    }
    if (pktDate(Date.parse(o.stage_changed_at)) === todayStr) b.cancelledToday.push(o)
  }
  // Pending: replies on booked orders first, then New, then From earlier; newest on top.
  const rank = (o) => (pendingType(o) === 'booked_reply' ? 0 : 1)
  b.pending.sort((x, y) => rank(x) - rank(y) || byNewest(x, y))
  for (const o of b.pending) (isNewOrder(o, since) ? b.pendingNew : b.pendingEarlier).push(o)
  b.followupsDue = b.followups.filter((o) => followupDueToday(o, now))
  b.followupsDoneToday = b.followups.filter((o) => !followupDueToday(o, now))
  // Latest first: the order just marked READY / whose screenshot just came in is on top.
  const latest = (field) => (x, y) => Date.parse(y[field] || y.updated_at || 0) - Date.parse(x[field] || x.updated_at || 0)
  b.ready.sort(latest('ready_at'))
  b.screenshot.sort(latest('updated_at'))
  b.archive.sort(byNewest)
  b.toPull.sort((x, y) => Date.parse(y.stage_changed_at || 0) - Date.parse(x.stage_changed_at || 0))
  b.cancelledRecent.sort((x, y) => Date.parse(y.stage_changed_at) - Date.parse(x.stage_changed_at))
  return b
}

export function useBoxes(data) {
  const { orders, openOrders, shifts, now } = data
  return useMemo(() => computeBoxes({ orders, openOrders, shifts, now }), [orders, openOrders, shifts, now])
}

export function countTypes(list) {
  const counts = { back: 0 }
  for (const o of list) {
    const t = pendingType(o)
    counts[t] = (counts[t] || 0) + 1
    if (o.back_from_archive_at) counts.back += 1
  }
  return counts
}
