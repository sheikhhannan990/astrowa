-- Handler workflow + logins, step 1 of 2 (ADDITIVE ONLY — safe while live).
--
-- Run once in Supabase → SQL Editor. Safe to re-run.
-- Nothing here removes or narrows existing access, so the current inbox keeps
-- working exactly as before. The lock-down (removing public access) is in
-- 2026_12_lockdown_after_login.sql and must only be run AFTER the new
-- frontend with logins is live.

-- ---------- Logins: link team members to Supabase Auth users ----------
alter table public.staff add column if not exists auth_user_id uuid;
alter table public.staff add column if not exists email text;
create unique index if not exists staff_auth_user_id_uniq on public.staff (auth_user_id) where auth_user_id is not null;
create unique index if not exists staff_email_uniq on public.staff (lower(email)) where email is not null;
-- Roles: 'admin' (founders) and 'agent' (order handler). Existing check stays.

-- True when the signed-in user is an active team member / an active admin.
-- SECURITY DEFINER so policies can call them without granting staff reads.
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff s where s.auth_user_id = auth.uid() and s.active);
$$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff s where s.auth_user_id = auth.uid() and s.active and s.role = 'admin');
$$;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;

-- ---------- Order workflow columns ----------
alter table public.orders add column if not exists payment_status text not null default 'none';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'orders_payment_status_check') then
    alter table public.orders add constraint orders_payment_status_check
      check (payment_status in ('none', 'bank_pending', 'screenshot_received', 'paid', 'not_received'));
  end if;
end $$;
alter table public.orders add column if not exists ready boolean not null default false;
alter table public.orders add column if not exists ready_at timestamptz;
alter table public.orders add column if not exists ready_by text;
alter table public.orders add column if not exists address_updated_at timestamptz;
alter table public.orders add column if not exists address_updated_by text;
-- Customer cancellations wait here until the handler has checked them
-- (catches people who tapped Cancel by mistake).
alter table public.orders add column if not exists cancel_review_needed boolean not null default false;
alter table public.orders add column if not exists payment_verified_at timestamptz;
alter table public.orders add column if not exists payment_verified_by text;
alter table public.orders add column if not exists imported boolean not null default false;

create index if not exists orders_open_work_idx on public.orders (stage, order_created_at)
  where stage in ('pending', 'confirmed');
create index if not exists orders_ready_idx on public.orders (ready) where ready;
create index if not exists orders_payment_status_idx on public.orders (payment_status)
  where payment_status in ('bank_pending', 'screenshot_received', 'not_received');
create index if not exists orders_shopify_id_idx on public.orders (shopify_order_id);

-- Backfill payment status for existing bank-deposit orders (only rows still at
-- the default, so re-running never overwrites newer values).
-- Paid = a team member verified the payment (confirmed_via 'payment').
update public.orders set payment_status = case
    when confirmed_via = 'payment' then 'paid'
    when stage = 'pending' then 'bank_pending'
    else 'none'
  end
where payment_method = 'bank' and payment_status = 'none';

-- ---------- Payment screenshots uploaded by the handler ----------
create table if not exists public.payment_screenshots (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references public.orders(id) on delete cascade,
  conversation_id  uuid references public.conversations(id) on delete set null,
  storage_path     text not null,
  mime_type        text,
  uploaded_by_id   uuid,
  uploaded_by_name text,
  created_at       timestamptz not null default now()
);
create index if not exists payment_screenshots_order_idx on public.payment_screenshots (order_id);
alter table public.payment_screenshots enable row level security;
drop policy if exists payment_screenshots_staff_read on public.payment_screenshots;
create policy payment_screenshots_staff_read on public.payment_screenshots
  for select to authenticated using (public.is_staff());

-- Private bucket for payment proofs (only signed-in team members can view).
insert into storage.buckets (id, name, public)
values ('payment-proofs', 'payment-proofs', false)
on conflict (id) do nothing;

-- Signed-in team members can read payment proofs and WhatsApp media
-- (needed once the media bucket is made private in the lock-down step).
drop policy if exists astrowa_staff_read_media on storage.objects;
create policy astrowa_staff_read_media on storage.objects
  for select to authenticated
  using (bucket_id in ('whatsapp-media', 'payment-proofs') and public.is_staff());

-- ---------- Read access for signed-in team members ----------
-- Added alongside the existing public policies (removed later in lock-down).
-- All writes keep going through the backend (service role).
do $$
declare t text;
begin
  foreach t in array array['orders', 'notes', 'followups', 'activity', 'staff',
                           'conversations', 'messages', 'customers'] loop
    execute format('drop policy if exists %I on public.%I', t || '_staff_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_staff())',
                   t || '_staff_read', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

-- ---------- Live updates for the new table ----------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public'
                       and tablename = 'payment_screenshots') then
    alter publication supabase_realtime add table public.payment_screenshots;
  end if;
end $$;
