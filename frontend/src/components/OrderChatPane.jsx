import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../utils/supabaseClient'
import ChatWindow from './ChatWindow'
import OrderPanel from './OrderPanel'

// The chat + order panel for one order, opened beside a list (or full
// screen on a phone). Orders without a chat (e.g. imported, never on
// WhatsApp) open just the order panel.
export default function OrderChatPane({ selected, data, isMobileView, onClose }) {
  const { orders, conversations, config, patchConversation, upsertOrder } = data
  const [fetchedConv, setFetchedConv] = useState(null)
  const [orderNotes, setOrderNotes] = useState([])

  const convById = useMemo(() => new Map(conversations.map((c) => [c.id, c])), [conversations])
  const liveConv = selected?.conversationId ? convById.get(selected.conversationId) : null

  // The inbox list holds the most recent chats; older ones are fetched.
  useEffect(() => {
    if (!selected?.conversationId || liveConv) { setFetchedConv(null); return undefined }
    let cancelled = false
    supabase.from('conversations').select('*').eq('id', selected.conversationId).maybeSingle()
      .then(({ data: row }) => { if (!cancelled) setFetchedConv(row || null) })
    return () => { cancelled = true }
  }, [selected?.conversationId, liveConv])
  const conv = liveConv || (fetchedConv?.id === selected?.conversationId ? fetchedConv : null)

  const order = orders.find((o) => o.id === selected?.orderId) || null
  const chatOrders = useMemo(() => {
    const phone = conv?.phone || order?.phone
    if (!phone && !conv) return order ? [order] : []
    const seen = new Set()
    return orders
      .filter((o) => (o.conversation_id === conv?.id || o.phone === phone) && !seen.has(o.id) && seen.add(o.id))
      .sort((a, b) => Date.parse(b.order_created_at) - Date.parse(a.order_created_at))
  }, [orders, conv, order])

  // Notes for chat-less orders.
  useEffect(() => {
    if (!selected || selected.conversationId) { setOrderNotes([]); return undefined }
    let cancelled = false
    const load = () => supabase.from('notes').select('*').eq('order_id', selected.orderId).order('created_at')
      .then(({ data: rows }) => { if (!cancelled) setOrderNotes(rows || []) })
    load()
    const channel = supabase.channel(`order-notes-${selected.orderId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notes', filter: `order_id=eq.${selected.orderId}` }, load)
      .subscribe()
    return () => { cancelled = true; supabase.removeChannel(channel) }
  }, [selected])

  useEffect(() => {
    if (!selected) return undefined
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.cd-backdrop')) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, onClose])

  if (!selected) return null

  let body
  if (selected.conversationId) {
    body = conv ? (
      <ChatWindow
        key={conv.id}
        conversation={conv}
        orders={chatOrders}
        config={config}
        focusOrderId={selected.orderId}
        defaultShowOrder
        onOrderUpdated={upsertOrder}
        onConversationUpdate={(id) => patchConversation(id, { unread_count: 0 })}
        onBack={onClose}
        isMobile={isMobileView}
      />
    ) : <div className="td-empty">Loading chat…</div>
  } else if (order) {
    body = (
      <OrderPanel
        conversation={{ id: null, phone: order.phone, customer_name: order.customer_name, shipping_address: order.shipping_address }}
        orders={chatOrders}
        notes={orderNotes}
        config={config}
        focusOrderId={order.id}
        onOrderUpdated={upsertOrder}
        onClose={onClose}
        isMobile={isMobileView}
      />
    )
  } else {
    body = <div className="td-empty">Order not found.</div>
  }
  return <div className={`orders-chat ${isMobileView ? 'is-mobile' : ''} ${selected.conversationId ? '' : 'is-panel-only'}`}>{body}</div>
}
