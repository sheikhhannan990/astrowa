// Shared order-workflow helpers: Pakistan time, labels, quick-reply
// variables and the rule-based reply suggestions.

export const PKT_OFFSET_MS = 5 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

// Start of "today" in Pakistan time, as a Date — regardless of the
// device's own timezone.
export function startOfTodayPKT(now = Date.now()) {
  return new Date(Math.floor((now + PKT_OFFSET_MS) / DAY_MS) * DAY_MS - PKT_OFFSET_MS)
}

export function pktHour(now = Date.now()) {
  return new Date(now + PKT_OFFSET_MS).getUTCHours()
}

// "2026-11-26T19:00" in PKT → ISO string with +05:00, for <input type=datetime-local>.
export function pktLocalInputToISO(value) {
  return value ? `${value}:00+05:00` : null
}

export function isoToPktLocalInput(date) {
  const d = new Date(date.getTime() + PKT_OFFSET_MS)
  return d.toISOString().slice(0, 16)
}

export function formatPkt(iso, opts = {}) {
  if (!iso) return ''
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Asia/Karachi',
    day: opts.noDate ? undefined : '2-digit',
    month: opts.noDate ? undefined : 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
}

// "4m", "2h 10m", "3d"
export function formatAge(fromIso, now = Date.now()) {
  if (!fromIso) return ''
  const mins = Math.max(0, Math.round((now - Date.parse(fromIso)) / 60000))
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60)
  if (h < 24) return mins % 60 ? `${h}h ${mins % 60}m` : `${h}h`
  return `${Math.floor(h / 24)}d`
}

// Hours left in WhatsApp's free 24h reply window (null = closed / unknown).
export function windowHoursLeft(lastCustomerMessageAt, now = Date.now()) {
  if (!lastCustomerMessageAt) return null
  const left = Date.parse(lastCustomerMessageAt) + DAY_MS - now
  return left > 0 ? left / 3600000 : null
}

export const STAGE_LABELS = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  shipped: 'Shipped',
  delivered: 'Delivered',
  returned: 'Returned',
}

export const FLAG_LABELS = {
  not_on_whatsapp: 'Not on WhatsApp',
  address_incomplete: 'Address incomplete',
  village_address: 'Village address',
  no_city: 'City missing',
  invalid_phone: 'Invalid phone',
  address_issue: 'Address issue raised',
  cancel_requested: 'Cancellation asked',
  payment_pending: 'Payment pending',
  unreachable: 'Unreachable',
  wrong_number: 'Wrong number',
  whatsapp_failed: 'WhatsApp send failed',
  refused_before: 'Refused before',
  important: 'Important',
}

export const CALL_OUTCOMES = [
  { id: 'confirmed', label: 'Confirmed', tone: 'good' },
  { id: 'no_answer', label: 'No answer', tone: 'warn' },
  { id: 'busy', label: 'Busy / off', tone: 'warn' },
  { id: 'call_back', label: 'Call back at…', tone: 'neutral' },
  { id: 'address_corrected', label: 'Address corrected', tone: 'neutral' },
  { id: 'wrong_number', label: 'Wrong number', tone: 'bad' },
  { id: 'cancelled', label: 'Cancelled', tone: 'bad' },
]

export const DEFAULT_CANCEL_REASONS = [
  'Changed mind', 'Ordered by mistake', 'Price / budget', 'Delivery time too long',
  'Ordered elsewhere', 'Fake / prank order', 'Duplicate order', 'Unreachable',
  'Refused advance payment', 'Other',
]

export const CANCEL_REASON_QUESTION = 'Can you please share reason for cancellation?'

const DEFAULT_DELIVERY = [
  { days: '1-2', cities: ['lahore'] },
  { days: '2-3', cities: ['karachi', 'islamabad', 'rawalpindi', 'faisalabad', 'multan', 'gujranwala',
    'sialkot', 'peshawar', 'hyderabad', 'sargodha', 'bahawalpur', 'sheikhupura'] },
]

export function deliveryDays(city, config) {
  const table = config?.delivery_days || DEFAULT_DELIVERY
  const c = (city || '').toLowerCase()
  const hit = table.find((row) => row.cities.some((name) => c.includes(name)))
  return hit ? hit.days : config?.default_delivery_days || '3-4'
}

export function phoneForDialing(phone) {
  return phone ? `+${phone}` : ''
}

// Opens the customer in whichever WhatsApp is on this phone/computer (e.g.
// the team's other account) — free follow-ups outside this inbox.
// On a computer, go straight to WhatsApp Web: the wa.me / api.whatsapp.com
// landing page turns emojis in a typed message into "�". Phones open the app.
const IS_PHONE = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
export function whatsappLink(phone, text) {
  if (!phone) return ''
  const digits = String(phone).replace(/\D/g, '')
  const t = text ? `&text=${encodeURIComponent(text)}` : ''
  return IS_PHONE ? `https://api.whatsapp.com/send?phone=${digits}${t}` : `https://web.whatsapp.com/send?phone=${digits}${t}`
}

// Same tab every time, so WhatsApp Web isn't opened again and again.
export const WHATSAPP_TAB = 'astrolamps-whatsapp'

// Date ranges for the orders page, as [startMs, endMs) in Pakistan time.
export function rangeFor(id, custom = {}) {
  const today = startOfTodayPKT().getTime()
  const day = 86400000
  if (id === 'yesterday') return [today - day, today]
  if (id === 'week') return [today - 6 * day, today + day]
  if (id === 'month') return [today - 29 * day, today + day]
  if (id === 'custom' && custom.from) {
    const from = Date.parse(`${custom.from}T00:00:00+05:00`)
    const to = Date.parse(`${custom.to || custom.from}T00:00:00+05:00`) + day
    return [from, Math.max(to, from + day)]
  }
  return [today, today + day]
}

export function pktDateInput(ms) {
  return new Date(ms + PKT_OFFSET_MS).toISOString().slice(0, 10)
}

export function firstName(name) {
  const n = (name || '').trim().split(/\s+/)[0]
  return n && n.toLowerCase() !== 'customer' ? n : ''
}

// Fill {name} {order} {total} {days} {city} {tracking} in quick replies.
export function fillVariables(text, { conversation, order, config }) {
  const city = order?.city || conversation?.shipping_address?.city || ''
  const values = {
    name: firstName(order?.customer_name || conversation?.customer_name),
    order: order?.order_number || conversation?.order_id || '',
    total: order?.total ? `Rs. ${Math.round(order.total).toLocaleString('en-PK')}` : '',
    days: deliveryDays(city, config),
    city,
    tracking: order?.tracking_number || conversation?.tracking_number || '',
  }
  return text
    .replace(/\{(name|order|total|days|city|tracking)\}/g, (_, key) => values[key] || '')
    .replace(/^(Hi|Hello|Dear)\s+,/m, '$1,')
}

// ---------- Notes ----------

// One-tap notes for the most common outcomes; anything else can be typed.
export const NOTE_PRESETS = [
  "Didn't pick call",
  "Didn't respond",
  'Call back later',
  'Confirmed on call',
  'Address confirmed',
  'Will pay advance',
  'Wrong number',
  'Wants to cancel',
]

// ---------- Suggested replies ----------
// Like Instagram's suggested replies: based on the order and what the
// customer just said, suggest the quick reply you'd normally send.
// Patterns come from your past chats.

const TOPICS = [
  ['ack', /^(ok+|okay|okk+|oky|okok|ok sir|sure|alright|perfect|done|thanks?|thank ?you|thankyou|ty|jazak\S*|👍\S*|great|nice|good|fine|theek|thik|acha|jee|ji)\W{0,3}( ?(thanks?|thank ?you|thankyou|sir|bhai|g|ji|jee))?\W{0,3}$/],
  ['cancel', /cancel|nahi chahiye|nhi chahiye|don'?t want|not want|wapis/],
  ['payment', /payment|paid|\bpay\b|bank|transfer|easypaisa|jazzcash|iban|screenshot|advance|account/],
  ['damage', /broken|damage|crack|not working|kharab|toot|tut gay|defect|replace|refund|warranty/],
  ['delivery', /when|kab|kb\b|tak\b|tk\b|deliver|parcel|receive|rider|dispatch|track|courier|reach|poncha|puhanch|pohanch|mil ja|kitne din|days|today|tomorrow|\bkal\b|abhi tak|still|yet|where|update/],
]

export function topicOf(text) {
  const t = (text || '').trim().toLowerCase()
  if (!t) return null
  for (const [name, rx] of TOPICS) if (rx.test(t)) return name
  return null
}

const findReply = (replies, rx) => replies.find((q) => rx.test(q.title || ''))

// Returns [{ id, label, reply? (quick reply), text?, action? }].
export function suggestReplies({ lastIncoming, order, conversation, quickReplies = [] }) {
  const out = []
  const add = (reply, label) => {
    if (reply && !out.some((s) => s.reply?.id === reply.id)) out.push({ id: reply.id, label: label || reply.title, reply })
  }
  const stage = order?.stage
  const flags = order?.flags || []
  const open = !order || stage === 'pending'
  const isBank = order?.payment_method === 'bank' || ['bank_pending', 'screenshot_received'].includes(conversation?.last_template)
  const topic = lastIncoming?.type === 'text' ? topicOf(lastIncoming.body) : null
  const sentPicture = lastIncoming && ['image', 'document'].includes(lastIncoming.type)

  // Order still open: the checks you'd do before dispatching.
  if (open && flags.includes('refused_before')) add(findReply(quickReplies, /advance|refus/i), 'Refused before → ask PKR 200')
  if (open && isBank && sentPicture && order?.payment_status !== 'screenshot_received' && order?.payment_status !== 'paid') {
    out.unshift({ id: 'shot', label: 'Screenshot received → admin', action: 'screenshot_in_chat' })
  }
  if (open && isBank && topic === 'payment' && !sentPicture) add(findReply(quickReplies, /bank details/i))

  // Whatever the stage, answer what the customer asked.
  if (topic === 'cancel' && stage !== 'cancelled') add(findReply(quickReplies, /reason/i))
  if (topic === 'damage') out.push({ id: 'video', label: 'Ask for video', text: 'Can you please share a video of the issue with us?' })
  if (topic === 'delivery' && stage === 'shipped' && order?.tracking_number) {
    out.push({ id: 'track', label: 'Send tracking', text:
      `Your order has been dispatched. You can track it here: https://postex.pk/tracking?cn=${order.tracking_number}` })
  }
  return out.slice(0, 4)
}

// ---------- Work queues (the handler's day, in order) ----------

export const PAYMENT_LABELS = {
  bank_pending: 'Bank — waiting for payment',
  screenshot_received: 'Screenshot received — admin to verify',
  paid: 'Paid ✓',
  not_received: 'Payment NOT received',
}

// Orders older than this sit in a collapsed "Older" group inside each list.
export const OLD_AFTER_DAYS = 7

// New-order lists in My work only show the last few days, so leftovers from
// before the handler started (or long-dead orders) don't flood his day. Older
// open orders are listed for admins instead and can still be found by search.
export const ACTIVE_DAYS = 3
export const WINDOWED_QUEUES = ['check', 'notwa', 'pending', 'bank']
export function isOldForWork(order, queue, now = Date.now()) {
  return WINDOWED_QUEUES.includes(queue) && ageDays(order.order_created_at, now) > ACTIVE_DAYS
}

// group: 'todo' = the handler works these, in this order; 'waiting' = nothing
// for him to do right now (booking, admin, later calls).
export const QUEUES = [
  { id: 'check', label: 'Check address', hint: 'Customer confirmed. Address complete → Mark READY. Not complete → call and fix it.', tone: 'good', group: 'todo' },
  { id: 'cancelled', label: 'Cancellations', hint: 'Customer cancelled. Mistake? Reopen it. Otherwise ask the reason.', tone: 'bad', group: 'todo' },
  { id: 'notwa', label: 'Not on WhatsApp', hint: 'Call to confirm the order and the address.', tone: 'warn', group: 'todo' },
  { id: 'pending', label: 'Not confirmed yet', hint: 'No reply to the confirmation message. Call to confirm.', tone: 'warn', group: 'todo' },
  { id: 'bank', label: 'Bank pending', hint: 'Ask for the payment screenshot, or offer COD.', tone: 'bank', group: 'todo' },
  { id: 'followup', label: "Today's follow-ups", hint: "Customers who didn't pick up. Call them again today.", tone: 'bad', group: 'todo' },
  { id: 'ready', label: 'Ready to book', hint: 'Book in Shopify → "Ready to book" view, then send the labels.', tone: 'ready', group: 'waiting' },
  { id: 'waiting_admin', label: 'Screenshot received', hint: 'Payment screenshot received. Admin will verify and mark paid.', tone: 'bank', group: 'waiting' },
]

export function workQueue(order, _followup, now = Date.now()) { // eslint-disable-line no-unused-vars
  if (order.stage === 'cancelled') return order.cancel_review_needed ? 'cancelled' : null
  if (!['pending', 'confirmed'].includes(order.stage)) return null
  if (order.stage === 'confirmed' && order.ready) return 'ready'
  const isBank = order.payment_method === 'bank'
  if (isBank && order.payment_status === 'screenshot_received' && order.stage === 'pending') return 'waiting_admin'
  // In follow-up (didn't pick up): one list, worked day by day.
  if (order.followup_state === 'open') return 'followup'
  const flags = order.flags || []
  if (order.stage === 'confirmed') return 'check'
  if (isBank && order.payment_status !== 'paid') return 'bank'
  if (flags.includes('not_on_whatsapp')) return 'notwa'
  return 'pending'
}

export function ageDays(iso, now = Date.now()) {
  return (now - Date.parse(iso)) / 86400000
}

export function formatAddressLines(addr) {
  const a = addr || {}
  return [a.address1, a.address2, [a.city, a.province].filter(Boolean).join(', ')].filter(Boolean)
}

export function money(n) {
  return `Rs. ${Math.round(Number(n) || 0).toLocaleString('en-PK')}`
}

// ---------- Follow-ups (no times: one step per day) ----------
export const NO_RESPONSE_REASON = 'No response after all follow-ups'
export const FOLLOWUP_STEPS = { 1: 'Day 1 – 2nd call', 2: 'Day 2 – call', 3: 'Day 3 – last call' }
export const FOLLOWUP_RESULT_LABELS = { open: 'In follow-up', confirmed: 'Confirmed', cancelled: 'Cancelled', no_response: 'No response' }

// Today's date in Pakistan as YYYY-MM-DD (matches followup_last_try_on).
export function pktDate(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

// On today's list: Day 1 2nd calls (same day) always; Day 2/3 once per day.
export function followupDueToday(order, now = Date.now()) {
  if (order.followup_state !== 'open') return false
  if ((order.followup_step || 1) === 1) return true
  const last = order.followup_last_try_on
  return !last || String(last) < pktDate(now)
}

// Tried today already (any call or message logged today, PKT).
export function followupTriedToday(order, now = Date.now()) {
  const today = pktDate(now)
  return (order.followup_log || []).some((e) => e.kind !== 'result' && pktDate(Date.parse(e.at)) === today)
}

// Per-day summary of the follow-up log: [{ day, calls, messages }] for days 1–3.
export function followupDays(order) {
  const days = [1, 2, 3].map((day) => ({ day, calls: 0, messages: 0 }))
  for (const e of order.followup_log || []) {
    const d = days[Math.min(Math.max(e.day || 1, 1), 3) - 1]
    if (e.kind === 'call') d.calls += 1
    else if (e.kind === 'message') d.messages += 1
  }
  return days
}

export function followupSummary(order) {
  return followupDays(order).filter((d) => d.calls || d.messages)
    .map((d) => `Day ${d.day}: ${[d.calls && `${d.calls} call${d.calls === 1 ? '' : 's'}`, d.messages && 'message'].filter(Boolean).join(' + ')}`)
    .join(' · ') || 'No attempts recorded'
}

// ---------- Boxes (mirrors order_box() in app.py) ----------
// Every order sits in exactly one box. The handler empties Pending; each
// action moves an order to another box.
export const BOX_LABELS = {
  pending: 'Pending', followups: 'Follow-ups', ready: 'Ready to book',
  screenshot: 'Screenshot received', cancelled: 'Cancelled', archive: 'Archive',
}

export function orderBox(o) {
  if (!o) return null
  if (o.stage === 'cancelled') return 'cancelled'
  if (o.stage === 'shipped') return o.booked_reply_at ? 'pending' : null
  if (!['pending', 'confirmed'].includes(o.stage)) return null
  if (o.archived_at) return 'archive'
  if (o.stage === 'confirmed' && o.ready) return 'ready'
  if (o.payment_method === 'bank' && o.payment_status === 'screenshot_received' && o.stage === 'pending') return 'screenshot'
  if (o.followup_state === 'open') return 'followups'
  return 'pending'
}

// What kind of order a Pending row is (its coloured tag and its buttons).
export const PENDING_TYPES = [
  { id: 'booked_reply', label: 'Booked · replied', hint: 'Customer wrote after booking. Read it: it may be a late cancellation.', tone: 'red' },
  { id: 'confirmed', label: 'Confirmed by customer', short: 'Confirmed', hint: 'Check the address → Mark READY.', tone: 'green' },
  { id: 'bank', label: 'Bank deposit', short: 'Bank', hint: 'Get the payment screenshot, or switch to COD.', tone: 'purple' },
  { id: 'not_confirmed', label: 'Not confirmed', hint: 'Call to confirm the order and address.', tone: 'amber' },
  { id: 'notwa', label: 'Not on WhatsApp', hint: 'Only a phone call works.', tone: 'grey' },
]

export function pendingType(o) {
  if (o.stage === 'shipped') return 'booked_reply'
  if (o.stage === 'confirmed') return 'confirmed'
  if (o.payment_method === 'bank' && o.payment_status !== 'paid') return 'bank'
  if ((o.flags || []).includes('not_on_whatsapp')) return 'notwa'
  return 'not_confirmed'
}

// The end of the last shift: orders after it are "New".
export function lastShiftEnd(shifts, now = Date.now()) {
  const today = pktDate(now)
  let best = 0
  for (const s of shifts || []) {
    let t = 0
    if (s.ended_at) t = Date.parse(s.ended_at)
    else if (pktDate(Date.parse(s.started_at)) !== today) t = Date.parse(s.started_at) // forgot End shift
    if (t > best) best = t
  }
  return best || null
}

export function isNewOrder(o, since) {
  if (!since) return true
  const t = Math.max(Date.parse(o.order_created_at) || 0, o.back_from_archive_at ? Date.parse(o.back_from_archive_at) : 0,
    o.booked_reply_at ? Date.parse(o.booked_reply_at) : 0)
  return t > since
}

// Shift starts after 11:15 am PKT are late.
export const SHIFT_START = { hour: 11, minute: 0, lateAfterMinute: 15 }
export function isLateStart(iso) {
  if (!iso) return false
  const d = new Date(Date.parse(iso) + PKT_OFFSET_MS)
  return d.getUTCHours() * 60 + d.getUTCMinutes() > SHIFT_START.hour * 60 + SHIFT_START.lateAfterMinute
}

export function formatDuration(ms) {
  if (!ms || ms < 0) return '—'
  const m = Math.round(ms / 60000)
  return `${Math.floor(m / 60)} h ${m % 60} m`
}

// ---------- WhatsApp Business follow-up messages ----------
// The WhatsApp button opens WhatsApp Business with the right message already
// typed, picked by the order's situation. The handler only presses Send.
const BANK_ACCOUNT_FALLBACK = 'Account Title: SHEIKH ARHAM SHAHZAD\nBank: Bank AL Habib\nAccount Number: 00070095063871013\nIBAN: PK57BAHL0007009506387101'

const rs = (n) => `Rs. ${(Number(n) || 0).toFixed(2)}`

export function followupMessage(order, config) {
  if (!order) return null
  const name = (order.customer_name || '').trim() || 'there'
  const num = order.order_number || ''
  const items = order.items_text || ''
  const address = formatAddressLines(order.shipping_address).join(', ')
  const bankUnpaid = order.payment_method === 'bank' && order.payment_status !== 'paid'
  if (!['pending', 'confirmed'].includes(order.stage) || order.ready) return null

  if (bankUnpaid) {
    const discount = Number(config?.bank_deposit_discount || 0)
    const total = Number(order.total) || 0
    const amount = discount > 0
      ? `Order Subtotal: ${rs(total)}\nUpdated Amount After Discount (Rs${discount.toFixed(0)} off): ${rs(Math.max(0, total - discount))}`
      : `Amount to transfer: ${rs(total)}`
    return {
      kind: 'bank',
      label: 'bank details + ask for the payment screenshot',
      text: `Hi ${name}, 👋\n\n`
        + `We've received your order ${num} successfully.\n\n`
        + `Items in your order: ${items}\n\n`
        + `💳 Payment Details\n${amount}\n\n`
        + `🏦 ${config?.bank_account_text || BANK_ACCOUNT_FALLBACK}\n\n`
        + `⏳ Your order is still pending. Kindly transfer the amount and share the payment screenshot here to complete your order.\n\n`
        + 'Thank you for choosing AstroLamps. ✨',
    }
  }
  if (order.stage === 'confirmed') {
    return {
      kind: 'address',
      label: 'order details + ask for the complete address',
      text: `Hi ${name}, 👋\n\n`
        + `Thank you for confirming your order ${num} with AstroLamps.\n\n`
        + `Items in your order: ${items}\n\n`
        + `Order Total: ${rs(order.total)}\n\n`
        + `📍 Delivery address we have:\n${address || '—'}\n\n`
        + 'The address you provided seems to be incomplete. Kindly share your complete address with house number, street number, or a nearby famous place so we can dispatch your order.\n\n'
        + 'Thank you for choosing AstroLamps. We truly appreciate your trust! ✨',
    }
  }
  return {
    kind: 'confirm',
    label: 'order details + ask them to confirm',
    text: `Hi ${name}, 👋\n\n`
      + `We've received your order ${num} at AstroLamps.\n\n`
      + `Items in your order: ${items}\n\n`
      + `Order Total: ${rs(order.total)}\n\n`
      + `📍 Delivery address: ${address || '—'}\n\n`
      + 'Estimated Delivery: 2–4 Working Days\n\n'
      + '⏳ Your order is still pending. Kindly confirm your order by replying here so we can dispatch it today.\n\n'
      + 'Thank you for choosing AstroLamps. We truly appreciate your trust! ✨',
  }
}

// wa.me link with the follow-up message for this order (plain chat if none fits).
export function followupLink(phone, order, config) {
  const msg = followupMessage(order, config)
  const button = { address: 'WhatsApp: ask for full address', confirm: 'WhatsApp: ask to confirm', bank: 'WhatsApp: bank details' }
  return {
    text: msg?.text || null,
    href: whatsappLink(phone, msg?.text),
    title: msg ? `Opens WhatsApp Business with the ${msg.label} message ready to send` : 'Open in WhatsApp Business',
    label: msg ? button[msg.kind] : 'WhatsApp',
  }
}
