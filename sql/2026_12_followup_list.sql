-- Follow-up list (additive). An order enters follow-up only when the handler
-- presses "Didn't pick up" (+ messaged on WhatsApp); notes never add it.
--   followup_state      open | confirmed | cancelled | no_response
--   followup_step       1 = Day 1 2nd call (end of shift), 2 = Day 2 call, 3 = Day 3 last call
--   followup_last_try_on  PKT date of the last attempt (a step is due once a day)
--   followup_log        [{day, kind: call|message|result, result, by, at}]
alter table public.orders
  add column if not exists followup_state text,
  add column if not exists followup_step smallint,
  add column if not exists followup_last_try_on date,
  add column if not exists followup_started_at timestamptz,
  add column if not exists followup_started_by text,
  add column if not exists followup_closed_at timestamptz,
  add column if not exists followup_closed_by text,
  add column if not exists followup_log jsonb not null default '[]'::jsonb;

alter table public.orders drop constraint if exists orders_followup_state_check;
alter table public.orders add constraint orders_followup_state_check
  check (followup_state is null or followup_state in ('open', 'confirmed', 'cancelled', 'no_response'));
alter table public.orders drop constraint if exists orders_followup_step_check;
alter table public.orders add constraint orders_followup_step_check
  check (followup_step is null or followup_step between 1 and 3);

create index if not exists orders_followup_state_idx on public.orders (followup_state)
  where followup_state is not null;
create index if not exists orders_followup_closed_idx on public.orders (followup_closed_at)
  where followup_closed_at is not null;
