import { useCallback, useEffect, useState } from 'react'
import { supabase } from './utils/supabaseClient'
import { getMe, errorText } from './utils/api'
import { StaffContext } from './utils/staffContext'
import useWorkspaceData from './utils/useWorkspaceData'
import { orderBox } from './utils/workflow'
import Inbox from './views/Inbox'
import Today from './views/Today'
import Work from './views/Work'
import Admin from './views/Admin'
import Followups from './views/Followups'
import './App.css'

const ICONS = {
  work: 'M9 11l3 3L22 4l-1.41-1.41L12 11.17 10.41 9.59zM21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11v2H5v14h14v-7h2z',
  today: 'M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V9h14v11zM7 11h5v5H7z',
  inbox: 'M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-2 12H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z',
  admin: 'M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm0 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm4 10H8v-1c0-1.33 2.67-2 4-2s4 .67 4 2v1z',
  followups: 'M20 15.5c-1.25 0-2.45-.2-3.57-.57a1.02 1.02 0 0 0-1.02.24l-2.2 2.2a15.07 15.07 0 0 1-6.59-6.59l2.2-2.21a.96.96 0 0 0 .25-1A11.36 11.36 0 0 1 8.5 4c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1 0 9.39 7.61 17 17 17 .55 0 1-.45 1-1v-3.5c0-.55-.45-1-1-1zM19 12h2a9 9 0 0 0-9-9v2c3.87 0 7 3.13 7 7zm-4 0h2c0-2.76-2.24-5-5-5v2c1.66 0 3 1.34 3 3z',
  signout: 'M10 17v-3H3v-4h7V7l5 5-5 5zm9-14H12v2h7v14h-7v2h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z',
}

function navFor(role) {
  const items = [
    { id: 'work', label: 'My work' },
    { id: 'today', label: 'Orders' },
    { id: 'inbox', label: 'Inbox' },
  ]
  if (role === 'admin') items.unshift({ id: 'admin', label: 'Admin' }, { id: 'followups', label: 'Follow-ups' })
  return items
}

function Icon({ d }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden>
      <path d={d} />
    </svg>
  )
}

export default function App() {
  const [session, setSession] = useState(undefined) // undefined = loading
  const [staff, setStaff] = useState(null)
  const [staffError, setStaffError] = useState(null)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session || null))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s || null))
    return () => sub.subscription.unsubscribe()
  }, [])

  const userId = session?.user?.id
  useEffect(() => {
    if (!userId) { setStaff(null); setStaffError(null); return }
    let cancelled = false
    setStaff(null)
    setStaffError(null)
    getMe()
      .then((res) => { if (!cancelled) setStaff(res.staff) })
      .catch((err) => { if (!cancelled) setStaffError(errorText(err, "Couldn't load your profile.")) })
    return () => { cancelled = true }
  }, [userId])

  const signOut = useCallback(() => supabase.auth.signOut(), [])

  if (session === undefined) return <div className="app-splash">Loading…</div>
  if (!session) return <SignIn />
  if (staffError) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="login-error">{staffError}</div>
          <button type="button" className="td-btn" onClick={signOut}>Sign out</button>
        </div>
      </div>
    )
  }
  if (!staff) return <div className="app-splash">Loading…</div>
  return (
    <StaffContext.Provider value={staff}>
      <Workspace key={staff.user_id} staff={staff} onSignOut={signOut} />
    </StaffContext.Provider>
  )
}

// Logins are usernames (e.g. "hannan"). Supabase needs an email behind the
// scenes, so a username maps to an internal address that never gets mail.
// Must match LOGIN_DOMAIN in scripts/create_user.py.
const LOGIN_DOMAIN = 'team.astrolamps.pk'
function loginEmail(username) {
  const u = username.trim().toLowerCase()
  return u.includes('@') ? u : `${u}@${LOGIN_DOMAIN}`
}

function SignIn() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    const { error: err } = await supabase.auth.signInWithPassword({ email: loginEmail(username), password })
    if (err) {
      setError(err.message === 'Invalid login credentials' ? 'Wrong username or password.' : err.message)
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <span className="login-logo" aria-hidden>💡</span>
          <div>
            <h1>AstroLamps Inbox</h1>
            <p>Sign in with your username.</p>
          </div>
        </div>
        <label htmlFor="li-user">Username</label>
        <input id="li-user" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off"
          spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required />
        <label htmlFor="li-pass">Password</label>
        <input id="li-pass" type="password" autoComplete="current-password" value={password}
          onChange={(e) => setPassword(e.target.value)} required />
        {error && <div className="login-error">{error}</div>}
        <button type="submit" className="td-btn td-btn-primary login-submit" disabled={busy || !username.trim() || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  )
}

function Workspace({ staff, onSignOut }) {
  const data = useWorkspaceData()
  const navItems = navFor(staff.role)
  const [view, setView] = useState(staff.role === 'admin' ? 'admin' : 'work')
  const [selectedConversationId, setSelectedConversationId] = useState(null)
  const [focusOrderId, setFocusOrderId] = useState(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [isMobileView, setIsMobileView] = useState(typeof window !== 'undefined' && window.innerWidth < 900)

  useEffect(() => {
    const onResize = () => setIsMobileView(window.innerWidth < 900)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const badges = {
    inbox: data.conversations.filter((c) => (c.unread_count || 0) > 0).length,
    work: data.openOrders.filter((o) => orderBox(o) === 'pending').length,
    followups: data.dueCount,
    admin: data.openOrders.filter((o) => o.payment_status === 'screenshot_received').length,
  }

  let content
  if (view === 'work') {
    content = <Work data={data} isMobileView={isMobileView} onChatOpenChange={setChatOpen} onGoToInbox={() => setView('inbox')} />
  } else if (view === 'followups' && staff.role === 'admin') {
    content = <Followups data={data} isMobileView={isMobileView} onChatOpenChange={setChatOpen} />
  } else if (view === 'admin' && staff.role === 'admin') {
    content = <Admin data={data} isMobileView={isMobileView} onChatOpenChange={setChatOpen} />
  } else if (view === 'today') {
    content = (
      <Today data={data} onOrderUpdated={data.upsertOrder} isMobileView={isMobileView} onChatOpenChange={setChatOpen} />
    )
  } else {
    content = (
      <Inbox
        data={data}
        staff={staff}
        selectedConversationId={selectedConversationId}
        onSelectConversation={(id) => { setSelectedConversationId(id); setFocusOrderId(null) }}
        focusOrderId={focusOrderId}
        isMobileView={isMobileView}
      />
    )
  }

  // On phones an open chat takes the full screen; hide the tab bar there.
  const hideTabs = isMobileView && ((view === 'inbox' && selectedConversationId) || (view !== 'inbox' && chatOpen))
  const switchView = (id) => { setView(id); setChatOpen(false) }

  return (
    <div className="app">
      <div className={isMobileView ? 'ws ws-mobile' : 'ws desktop-view'}>
        {!isMobileView && (
          <nav className="ws-rail" aria-label="Main">
            {navItems.map((n) => (
              <button key={n.id} type="button" className={`ws-nav ${view === n.id ? 'is-active' : ''}`} onClick={() => switchView(n.id)} title={n.label}>
                <Icon d={ICONS[n.id]} />
                <span>{n.label}</span>
                {badges[n.id] > 0 && <span className="ws-badge">{badges[n.id]}</span>}
              </button>
            ))}
            <span className="ws-rail-spacer" />
            <div className="ws-user" title={`${staff.name} (${staff.role === 'admin' ? 'Admin' : 'Order handler'})`}>
              {(staff.name || '?')[0].toUpperCase()}
            </div>
            <button type="button" className="ws-nav ws-signout" onClick={onSignOut} title={`Signed in as ${staff.name} — sign out`}>
              <Icon d={ICONS.signout} />
              <span>Sign out</span>
            </button>
          </nav>
        )}
        <div className="ws-content">{content}</div>
        {isMobileView && !hideTabs && (
          <nav className="ws-tabs" aria-label="Main">
            {navItems.map((n) => (
              <button key={n.id} type="button" className={`ws-tab ${view === n.id ? 'is-active' : ''}`} onClick={() => switchView(n.id)}>
                <Icon d={ICONS[n.id]} />
                <span>{n.label}</span>
                {badges[n.id] > 0 && <span className="ws-badge">{badges[n.id]}</span>}
              </button>
            ))}
            <button type="button" className="ws-tab" onClick={onSignOut}>
              <Icon d={ICONS.signout} />
              <span>Sign out</span>
            </button>
          </nav>
        )}
      </div>
    </div>
  )
}
