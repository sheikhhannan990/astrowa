import { followupDays } from '../utils/workflow'

// Day 1 · Day 2 · Day 3 with the calls (📞) and WhatsApp messages (💬) made on each.
export default function FollowupTracker({ order }) {
  const days = followupDays(order)
  const step = order.followup_step || 1
  return (
    <span className="dp-fu-track" title="Follow-up progress">
      {days.map((d) => {
        const done = d.calls > 0
        const current = order.followup_state === 'open' && (d.day === step || (step === 1 && d.day === 1))
        return (
          <span key={d.day} className={`dp-fu-dot ${done ? 'is-done' : ''} ${current ? 'is-current' : ''}`}>
            <b>Day {d.day}</b>
            {done ? `${'📞'.repeat(Math.min(d.calls, 3))}${d.messages ? '💬' : ''}` : '—'}
          </span>
        )
      })}
    </span>
  )
}
