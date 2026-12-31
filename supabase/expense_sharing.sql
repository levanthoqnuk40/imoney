-- Apply after shared_expenses.sql
begin;
alter table public.expense_events add column if not exists receipt_url text;
alter table public.expense_events add column if not exists share_signal uuid not null default gen_random_uuid();
create table if not exists public.expense_links (
 token uuid primary key default gen_random_uuid(),
 event_id uuid not null references public.expense_events on delete cascade,
 participant_id uuid references public.expense_participants on delete cascade,
 expires_at timestamptz not null,
 revoked boolean not null default false,
 names boolean not null default true,
 amounts boolean not null default true,
 payments boolean not null default true,
 receipt boolean not null default false,
 details boolean not null default false,
 reports boolean not null default false,
 bank jsonb,
 check (not payments or amounts),
 check (not reports or payments),
 check (bank is null or payments)
);
create table if not exists public.expense_reports (
 id uuid primary key default gen_random_uuid(),
 event_id uuid not null references public.expense_events on delete cascade,
 participant_id uuid not null references public.expense_participants on delete cascade,
 amount numeric not null check(amount>0),
 created_at timestamptz default now(),
 resolved boolean not null default false
);
create unique index if not exists expense_report_pending on public.expense_reports(event_id,participant_id) where not resolved;
create index if not exists expense_links_event on public.expense_links(event_id);
alter table public.expense_links enable row level security;
alter table public.expense_reports enable row level security;
revoke all on public.expense_links, public.expense_reports from public,anon,authenticated;
grant select on public.expense_links, public.expense_reports to authenticated;
grant insert(event_id,participant_id,expires_at,names,amounts,payments,receipt,details,reports,bank), update(revoked) on public.expense_links to authenticated;
drop policy if exists manage_links on public.expense_links;
create policy manage_links on public.expense_links to authenticated
using (exists(select from public.expense_events e where e.id=event_id and e.user_id=auth.uid()))
with check (exists(select from public.expense_events e where e.id=event_id and e.user_id=auth.uid())
 and (participant_id is null or exists(select from public.expense_participants p where p.id=participant_id and p.event_id=expense_links.event_id and not p.is_owner)));
drop policy if exists read_reports on public.expense_reports;
create policy read_reports on public.expense_reports for select to authenticated
using (exists(select from public.expense_events e where e.id=event_id and e.user_id=auth.uid()));

create or replace function public.read_expense_link(k uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('signal',e.share_signal,'title',e.title,'date',e.event_date,'deadline',e.due_date,
 'total',case when l.participant_id is null then e.total_amount end,
 'description',case when l.details then e.description end,
 'receipt',case when l.receipt then e.receipt_url end,
 'bank',l.bank,'reports',l.reports,'individual',l.participant_id is not null,
 'members',(select jsonb_agg(jsonb_build_object(
 'id',p.id,'name',case when l.names then p.display_name end,'owner',p.is_owner,
 'due',case when l.amounts then s.amount_due end,
 'visible',l.payments,'history',case when l.payments and not p.is_owner then
 (select jsonb_agg(jsonb_build_object('date',r.repayment_date,'amount',r.amount) order by r.created_at desc)
 from public.repayments r where r.event_id=e.id and r.participant_id=p.id) end,
 'pending',l.reports and exists(select from public.expense_reports a where a.event_id=e.id and a.participant_id=p.id and not resolved),
 'memo',case when l.bank is not null and not p.is_owner then 'IMN CH '||right(e.id::text,5)||right(p.id::text,5) end
 ) order by p.is_owner desc,p.id)
 from public.expense_participants p join public.expense_splits s on s.participant_id=p.id and s.event_id=e.id
 where p.event_id=e.id and (l.participant_id is null or p.id=l.participant_id)))
 from public.expense_links l join public.expense_events e on e.id=l.event_id
 where l.token=k and not l.revoked and l.expires_at>now()
$$;

create or replace function public.report_expense_payment(k uuid, member uuid, paid numeric) returns void
language plpgsql security definer set search_path='' as $$
declare ev uuid;
begin
 select event_id into ev from public.expense_links where token=k and reports and not revoked
 and expires_at>now() and (participant_id is null or participant_id=member) for share;
 if ev is null or paid is null or paid<=0 or trunc(paid)<>paid or not exists(
 select from public.expense_splits s join public.expense_participants p on p.id=s.participant_id
 where p.event_id=ev and s.event_id=ev and p.id=member and not p.is_owner
 and s.amount_due >= paid + coalesce((select sum(amount) from public.repayments where event_id=ev and participant_id=member),0))
 then raise exception 'invalid payment'; end if;
 insert into public.expense_reports(event_id,participant_id,amount) values(ev,member,paid);
end $$;

create or replace function public.resolve_expense_report(report uuid, accept boolean) returns void
language plpgsql security definer set search_path='' as $$
declare a public.expense_reports;
begin
 select r.* into a from public.expense_reports r join public.expense_events e on e.id=r.event_id
 where r.id=report and not r.resolved and e.user_id=auth.uid() for update;
 if not found then raise exception 'unavailable'; end if;
 if accept then
 if not exists(select from public.expense_splits s where s.event_id=a.event_id and s.participant_id=a.participant_id
 and s.amount_due >= a.amount+coalesce((select sum(amount) from public.repayments where event_id=a.event_id and participant_id=a.participant_id),0))
 then raise exception 'balance changed'; end if;
 insert into public.repayments(event_id,participant_id,repayment_date,amount,payment_method,note)
 values(a.event_id,a.participant_id,(now() at time zone 'Asia/Ho_Chi_Minh')::date,a.amount,'transfer','Chủ khoản chi xác nhận');
 update public.expense_events set status=case when exists(
 select from public.expense_splits s join public.expense_participants p on p.id=s.participant_id
 where s.event_id=a.event_id and not p.is_owner and s.amount_due>coalesce(
 (select sum(amount) from public.repayments where event_id=a.event_id and participant_id=p.id),0))
 then 'partial' else 'settled' end, updated_at=now() where id=a.event_id;
 end if;
 update public.expense_reports set resolved=true where id=a.id;
end $$;

-- Incoming SePay or manual payment supersedes an outstanding notification.
create or replace function public.close_expense_report() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update public.expense_reports set resolved=true where event_id=new.event_id and participant_id=new.participant_id and not resolved and amount=new.amount;
 return new;
end $$;
drop trigger if exists close_expense_report on public.repayments;
create trigger close_expense_report after insert on public.repayments for each row execute function public.close_expense_report();
revoke all on function public.resolve_expense_report(uuid,boolean),public.close_expense_report(),public.read_expense_link(uuid),public.report_expense_payment(uuid,uuid,numeric) from public,anon,authenticated;
grant execute on function public.read_expense_link(uuid),public.report_expense_payment(uuid,uuid,numeric) to authenticated,anon;
grant execute on function public.resolve_expense_report(uuid,boolean) to authenticated;
-- Only invalidate the view. Never send link tokens or expense records to a channel.
create or replace function public.notify_expense_links() returns trigger
language plpgsql security definer set search_path='' as $$
declare signal uuid;
begin
 if tg_table_name='expense_links' then
   select share_signal into signal from public.expense_events where id=coalesce(new.event_id,old.event_id);
 elsif tg_table_name='expense_events' then
   signal:=coalesce(new.share_signal,old.share_signal);
 else
   select share_signal into signal from public.expense_events
   where id=coalesce(new.event_id,old.event_id)
   and exists(select from public.expense_links where event_id=coalesce(new.event_id,old.event_id) and not revoked and expires_at>now());
 end if;
 if signal is not null then
   perform realtime.send('{}'::jsonb,'refresh','expense:'||signal::text,false);
 end if;
 return null;
exception when others then
 -- Broadcast availability must never prevent repayment or revocation.
 return null;
end $$;
revoke all on function public.notify_expense_links() from public,anon,authenticated;
do $$
declare t text;
begin
 foreach t in array array['expense_events','expense_participants','expense_splits','repayments','expense_reports','expense_links'] loop
   execute format('drop trigger if exists notify_expense_links on public.%I',t);
   execute format('create trigger notify_expense_links after insert or update or delete on public.%I for each row execute function public.notify_expense_links()',t);
 end loop;
end $$;
commit;
