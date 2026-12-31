-- Signed changes to the balance after the original debt and legacy payments.
create table if not exists public.debt_entries (
  id uuid primary key,
  debt_id uuid not null references public.debts(id) on delete cascade,
  amount bigint not null check (amount <> 0),
  payment_date date not null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists debt_entries_parent on public.debt_entries(debt_id);
alter table public.debt_entries enable row level security;
grant select, insert on public.debt_entries to authenticated;
drop policy if exists own_entries on public.debt_entries;
create policy own_entries on public.debt_entries for select to authenticated
using (exists (select 1 from public.debts d where d.id = debt_id and d.user_id = auth.uid()));
drop policy if exists add_own_entries on public.debt_entries;
create policy add_own_entries on public.debt_entries for insert to authenticated
with check (exists (select 1 from public.debts d where d.id = debt_id and d.user_id = auth.uid()));
