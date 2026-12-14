-- Fresh start for the Pending box workflow (14 December 2026). Run ONCE,
-- after 2026_12_boxes_archive_shifts.sql. Nothing is deleted.

begin;

-- 1. Shopify check (done 14 Dec): open here, but finished in Shopify.
update public.orders set stage = 'shipped', ready = false, ready_at = null, ready_by = null,
  stage_changed_at = now(), stage_changed_by = 'Shopify check', updated_at = now(),
  followup_state = case when followup_state = 'open' then 'confirmed' else followup_state end,
  tracking_number = case order_number
    when '#21265' then '29218880016859' when '#22007' then '23218880017894' when '#22722' then '20218880018097' end
where order_number in ('#21265', '#22007', '#22722') and stage in ('pending', 'confirmed');

update public.orders set stage = 'cancelled', cancel_reason = 'Cancelled in Shopify', cancel_review_needed = false,
  ready = false, ready_at = null, ready_by = null,
  stage_changed_at = now(), stage_changed_by = 'Shopify check', updated_at = now()
where order_number in ('#20548', '#20642', '#20751', '#20758') and stage in ('pending', 'confirmed');

-- 2. Follow-ups start empty. Their call history stays in followup_log / notes.
--    Orders from 10 Dec onward go back to Pending (From earlier); older ones are archived below.
update public.orders set followup_state = null, followup_step = null, updated_at = now()
where followup_state = 'open' and stage in ('pending', 'confirmed');

-- 3. Archive every open order placed before 10 December (PKT) that isn't READY.
update public.orders set archived_at = now(), archived_by = 'Fresh start (before 10 Dec)', updated_at = now()
where stage in ('pending', 'confirmed') and not ready and archived_at is null
  and order_created_at < '2026-12-10T00:00:00+05:00';

-- 4. "Last shift" line: everything after #22756 (the last order shipped) is New at Ayyan's first shift.
insert into public.shifts (staff_id, staff_name, started_at, ended_at, note)
select s.user_id, s.name, o.order_created_at, o.order_created_at, 'Fresh start: orders after #22756 are new'
from public.staff s, public.orders o
where s.username = 'ayyan' and o.order_number = '#22756'
  and not exists (select 1 from public.shifts where note like 'Fresh start%');

insert into public.activity (actor_name, kind, summary)
values ('System', 'archive', 'Fresh start: archived open orders from before 10 Dec, follow-ups emptied, #22756 set as the last-shift line');

commit;
