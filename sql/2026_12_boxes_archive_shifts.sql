-- Pending box workflow: archive, cancelled after booking, replies on booked
-- orders, and shifts (attendance). ADDITIVE ONLY: safe while live. Re-runnable.

-- ---------- Archive (orders from before the fresh-start line) ----------
-- An archived order is still pending/confirmed, but off every work list.
-- It comes back to Pending by itself when the customer replies.
alter table public.orders add column if not exists archived_at timestamptz;
alter table public.orders add column if not exists archived_by text;
-- Set when an archived (or "no response") order came back because the
-- customer replied, or was moved back by hand. Shows the "Back from archive"
-- tag until the order leaves Pending.
alter table public.orders add column if not exists back_from_archive_at timestamptz;

-- ---------- Booked orders the customer wrote about ----------
-- A customer message within 2 days of booking: may be a late cancellation.
alter table public.orders add column if not exists booked_reply_at timestamptz;

-- ---------- Cancelled after booking: pull the parcel before dispatch ----------
alter table public.orders add column if not exists pull_status text;
alter table public.orders add column if not exists pulled_at timestamptz;
alter table public.orders add column if not exists pulled_by text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'orders_pull_status_check') then
    alter table public.orders add constraint orders_pull_status_check
      check (pull_status is null or pull_status in ('to_pull', 'pulled'));
  end if;
end $$;

create index if not exists orders_archived_idx on public.orders (archived_at) where archived_at is not null;
create index if not exists orders_to_pull_idx on public.orders (pull_status) where pull_status = 'to_pull';
create index if not exists orders_booked_reply_idx on public.orders (booked_reply_at) where booked_reply_at is not null;

-- ---------- Shifts (Start shift / End shift = attendance) ----------
create table if not exists public.shifts (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid,
  staff_name  text not null,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  ended_auto  boolean not null default false,   -- forgot End shift: last action taken as the end
  summary     jsonb,                              -- what was left at End shift
  note        text,
  created_at  timestamptz not null default now()
);
create index if not exists shifts_started_idx on public.shifts (started_at desc);
create index if not exists shifts_staff_idx on public.shifts (staff_id, started_at desc);
alter table public.shifts enable row level security;
drop policy if exists shifts_staff_read on public.shifts;
create policy shifts_staff_read on public.shifts for select to authenticated using (public.is_staff());
grant select on public.shifts to authenticated;
-- Only signed-in team members can read shifts; all writes go through the backend.

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'shifts') then
    alter publication supabase_realtime add table public.shifts;
  end if;
end $$;
