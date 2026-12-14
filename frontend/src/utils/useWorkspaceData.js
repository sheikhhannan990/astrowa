import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase, fetchPaged } from './supabaseClient'
import { getConfig } from './api'
import { followupDueToday } from './workflow'

// A month of orders, so Yesterday / Last 7 days / 30 days filters are instant.
const ORDER_DAYS = 31

function byLastMessageDesc(a, b) {
  const ta = a.last_message_at ? Date.parse(a.last_message_at) : 0
  const tb = b.last_message_at ? Date.parse(b.last_message_at) : 0
  return tb - ta
}

// Merge one realtime postgres_changes event into a list of rows.
function applyChange(list, payload, sort) {
  if (payload.eventType === 'DELETE') {
    const id = payload.old?.id
    return id ? list.filter((r) => r.id !== id) : list
  }
  const row = payload.new
  if (!row?.id) return list
  const exists = list.some((r) => r.id === row.id)
  const next = exists ? list.map((r) => (r.id === row.id ? { ...r, ...row } : r)) : [row, ...list]
  return sort ? next.sort(sort) : next
}

// Orders that still need work, whatever day they were placed (archived ones
// too, so they can be searched and come back).
export function isOpenOrder(o) {
  return o.stage === 'pending' || o.stage === 'confirmed' || (o.stage === 'cancelled' && o.cancel_review_needed)
    || o.pull_status === 'to_pull' || (o.stage === 'shipped' && !!o.booked_reply_at)
}

const SHIFT_DAYS = 35

function mergeById(a, b) {
  const map = new Map()
  for (const r of a) map.set(r.id, r)
  for (const r of b) map.set(r.id, { ...map.get(r.id), ...r })
  return [...map.values()]
}

// Chats, recent orders, open (unfinished) orders and open follow-ups, kept
// live with Supabase realtime. Shared by every page.
export default function useWorkspaceData() {
  const [conversations, setConversations] = useState([])
  const [recentOrders, setRecentOrders] = useState([])
  const [openRows, setOpenRows] = useState([])
  const [followups, setFollowups] = useState([])
  const [shifts, setShifts] = useState([])
  const [config, setConfig] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [now, setNow] = useState(Date.now())

  // Re-evaluate "due now" every minute.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(t)
  }, [])

  const fetchConversations = useCallback(async () => {
    const { data, error: err } = await supabase
      .from('conversations')
      .select('*')
      .order('last_message_at', { ascending: false })
      .limit(1000)
    if (err) throw err
    setConversations(data || [])
  }, [])

  const fetchOrders = useCallback(async () => {
    const since = new Date(Date.now() - ORDER_DAYS * 86400000).toISOString()
    const [recent, open] = await Promise.all([
      fetchPaged((from, to) =>
        supabase.from('orders').select('*')
          .gte('order_created_at', since)
          .order('order_created_at', { ascending: false })
          .range(from, to)),
      fetchPaged((from, to) =>
        supabase.from('orders').select('*')
          .or('stage.in.(pending,confirmed),cancel_review_needed.eq.true,pull_status.eq.to_pull,booked_reply_at.not.is.null')
          .order('order_created_at', { ascending: true })
          .range(from, to)),
    ])
    setRecentOrders(recent)
    setOpenRows(open)
  }, [])

  const fetchFollowups = useCallback(async () => {
    const rows = await fetchPaged((from, to) =>
      supabase.from('followups').select('*').is('done_at', null)
        .order('due_at', { ascending: true }).range(from, to))
    setFollowups(rows)
  }, [])

  // Shifts (attendance). Missing table (before the SQL is run) = no shifts.
  const fetchShifts = useCallback(async () => {
    const since = new Date(Date.now() - SHIFT_DAYS * 86400000).toISOString()
    const { data, error: err } = await supabase.from('shifts').select('*')
      .gte('started_at', since).order('started_at', { ascending: false }).limit(500)
    if (err) { console.warn('shifts:', err.message); setShifts([]); return }
    setShifts(data || [])
  }, [])

  const refreshAll = useCallback(async ({ silent = false } = {}) => {
    try {
      if (!silent) setLoading(true)
      await Promise.all([fetchConversations(), fetchOrders(), fetchFollowups(), fetchShifts()])
      setError(null)
    } catch (err) {
      console.error('Failed to load workspace data:', err)
      setError(err.message || String(err))
    } finally {
      setLoading(false)
    }
  }, [fetchConversations, fetchOrders, fetchFollowups, fetchShifts])

  useEffect(() => {
    refreshAll()
    getConfig().then(setConfig).catch(() => setConfig(null))
  }, [refreshAll])

  useEffect(() => {
    const onOrder = (p) => {
      setRecentOrders((prev) => applyChange(prev, p))
      setOpenRows((prev) => {
        const next = applyChange(prev, p)
        return next.filter((o) => isOpenOrder(o))
      })
    }
    const channel = supabase
      .channel('workspace')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' },
        (p) => setConversations((prev) => applyChange(prev, p, byLastMessageDesc)))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, onOrder)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'followups' },
        (p) => setFollowups((prev) => applyChange(prev, p).filter((f) => !f.done_at)))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' },
        (p) => setShifts((prev) => applyChange(prev, p).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))))
      .subscribe((status) => {
        // Full refresh on every (re)connect so nothing is missed.
        if (status === 'SUBSCRIBED') refreshAll({ silent: true })
      })
    return () => {
      supabase.removeChannel(channel)
    }
  }, [refreshAll])

  const patchConversation = useCallback((id, fields) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, ...fields } : c)))
  }, [])

  // Apply an order returned by the API right away (realtime will confirm).
  const upsertOrder = useCallback((order) => {
    if (!order?.id) return
    const evt = { eventType: 'UPDATE', new: order }
    setRecentOrders((prev) => applyChange(prev, evt))
    setOpenRows((prev) => applyChange(prev, evt).filter((o) => isOpenOrder(o)))
  }, [])

  // Every order we know about (recent month + older unfinished ones).
  const orders = useMemo(() => mergeById(recentOrders, openRows)
    .sort((a, b) => Date.parse(b.order_created_at) - Date.parse(a.order_created_at)), [recentOrders, openRows])
  const openOrders = useMemo(() => orders.filter(isOpenOrder), [orders])

  const followupsByOrder = useMemo(() => {
    const map = new Map()
    for (const f of followups) {
      if (!f.order_id) continue
      const prev = map.get(f.order_id)
      if (!prev || Date.parse(f.due_at) < Date.parse(prev.due_at)) map.set(f.order_id, f)
    }
    return map
  }, [followups])

  // Follow-ups still to do today (nav badge).
  const dueCount = useMemo(() => openOrders.filter((o) => followupDueToday(o, now)).length, [openOrders, now])

  return {
    conversations, orders, openOrders, followups, followupsByOrder, dueCount, now, shifts, setShifts,
    config, loading, error, refreshAll, patchConversation, upsertOrder,
  }
}
