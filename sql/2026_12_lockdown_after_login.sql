-- Handler workflow + logins, step 2 of 2: LOCK DOWN public access.
--
-- ⚠️  Run ONLY after:
--   1. 2026_12_handler_workflow.sql has been run,
--   2. every team member has a login (scripts/create_user.py),
--   3. the new frontend (with the login screen) is live on Netlify, and
--   4. AUTH_REQUIRED=true is set on the backend.
-- Running it earlier makes the old inbox go blank (it reads with the public key).
--
-- After this, the public "anon" key can no longer read or change anything.
-- Signed-in team members can read; every change goes through the backend.

-- ---------- 1. Remove the old "anyone can read" policies ----------
drop policy if exists staff_read on public.staff;
drop policy if exists orders_read on public.orders;
drop policy if exists notes_read on public.notes;
drop policy if exists followups_read on public.followups;
drop policy if exists activity_read on public.activity;

-- ---------- 2. Turn on row-level security everywhere ----------
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.customers enable row level security;
alter table public.message_status_events enable row level security;
-- (orders, notes, followups, activity, staff, quick_replies, customer_orders,
--  processed_events, payment_screenshots already have it on.)

-- ---------- 3. The public key gets nothing ----------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;

-- Signed-in users can only READ (through the staff policies); no direct writes.
revoke insert, update, delete, truncate on all tables in schema public from authenticated;
grant select on public.orders, public.notes, public.followups, public.activity, public.staff,
  public.conversations, public.messages, public.customers, public.payment_screenshots to authenticated;

-- ---------- 4. Close the public RPC flagged by the security advisor ----------
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

-- ---------- 5. Make WhatsApp media private ----------
-- The new frontend loads media through short-lived signed links, so this
-- no longer breaks pictures in chats.
update storage.buckets set public = false where id = 'whatsapp-media';
