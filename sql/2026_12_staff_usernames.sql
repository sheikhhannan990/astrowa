-- Usernames for sign-in (additive). Logins use <username>@team.astrolamps.pk
-- behind the scenes; people only type the username.
alter table public.staff add column if not exists username text;
create unique index if not exists staff_username_key on public.staff (lower(username));
alter table public.staff drop constraint if exists staff_username_format;
alter table public.staff add constraint staff_username_format
  check (username is null or username ~ '^[a-z0-9][a-z0-9._-]{1,29}$');

-- Hannan (existing admin, keeps his history) and Ayyan (order handler).
update public.staff set username = 'hannan', email = 'hannan@team.astrolamps.pk'
 where name = 'Hannan' and username is null;
insert into public.staff (name, role, active, username, email)
select 'Ayyan', 'agent', true, 'ayyan', 'ayyan@team.astrolamps.pk'
 where not exists (select 1 from public.staff where username = 'ayyan');
