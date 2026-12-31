-- After shared_expenses.sql, expense_sharing.sql and the SePay integration.
begin;
set local lock_timeout = '5s';
alter table public.sepay_transactions add column if not exists expense_result text;
create unique index if not exists repayments_sepay_reference_unique
 on public.repayments(reference_no) where payment_method='transfer' and reference_no is not null;

-- The webhook RPC intentionally has an empty search_path. Its legacy AFTER INSERT
-- trigger must resolve its own tables explicitly, even when called from that RPC.
CREATE OR REPLACE FUNCTION public.process_sepay_transaction()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
 v_user_id UUID;
 v_type VARCHAR(10);
 v_category VARCHAR(50);
 v_tx_date DATE;
BEGIN
 SELECT user_id INTO v_user_id FROM public.bank_account_mapping
 WHERE account_number = NEW.account_number AND is_active = true LIMIT 1;
 IF v_user_id IS NULL THEN RETURN NEW; END IF;
 IF NEW.transfer_type = 'in' THEN
  v_type := 'income'; v_category := 'Chuyển khoản nhận';
 ELSE
  v_type := 'expense'; v_category := 'Chuyển khoản đi';
 END IF;
 v_tx_date := COALESCE(NEW.transaction_date::DATE, CURRENT_DATE);
 INSERT INTO public.transactions
  (user_id, type, amount, category, description, transaction_date, currency, source, sepay_transaction_id)
 VALUES (v_user_id, v_type, NEW.transfer_amount, v_category,
  COALESCE(NEW.description, 'Giao dịch từ ' || COALESCE(NEW.gateway, 'ngân hàng')),
  v_tx_date, 'VND', 'sepay', NEW.id);
 UPDATE public.sepay_transactions SET processed = true WHERE id = NEW.id;
 RETURN NEW;
END;
$function$;

-- Serialize cash/manual entries and report approvals with webhook payments.
create or replace function public.guard_sepay_repayment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.expense_events where id=new.event_id for no key update;
 if new.reference_no is null and exists (
   select from public.repayments r where r.event_id=new.event_id and r.participant_id=new.participant_id
   and r.payment_method='transfer' and r.reference_no is not null
 ) and new.amount + (select sum(r.amount) from public.repayments r where r.event_id=new.event_id and r.participant_id=new.participant_id)
 > (select min(s.amount_due) from public.expense_splits s where s.event_id=new.event_id and s.participant_id=new.participant_id)
 then raise exception 'Repayment exceeds remaining balance after SePay'; end if;
 if new.reference_no is null and exists (
   select from public.repayments r
   where r.event_id=new.event_id and r.participant_id=new.participant_id
     and r.payment_method='transfer' and r.reference_no is not null
     and (r.created_at >= now()-interval '24 hours' or r.repayment_date=new.repayment_date)
     and r.amount=new.amount
 ) then
   raise exception 'Possible duplicate of a SePay repayment. Review the bank reference first.';
 end if;
 return new;
end $$;
revoke all on function public.guard_sepay_repayment() from public,anon,authenticated;
drop trigger if exists guard_sepay_repayment on public.repayments;
create trigger guard_sepay_repayment before insert on public.repayments
 for each row execute function public.guard_sepay_repayment();

-- Private helper. Called only for a freshly inserted, authenticated bank transaction.
create or replace function public.match_sepay_expense(t public.sepay_transactions)
returns text language plpgsql security definer set search_path='' as $$
declare
 codes text[];
 owner_id uuid;
 ev uuid;
 member uuid;
 payment_day date;
 due numeric;
begin
 if t.transfer_type is distinct from 'in' then return 'ignored'; end if;
 select array_agg(m[1]) into codes
 from regexp_matches(lower(t.description),'imn[[:space:]]*ch[[:space:]]*([a-f0-9]{10})(?![a-z0-9])','g') m;
 if codes is null then
   return case when lower(t.description) ~ 'imn[[:space:]]*ch' then 'review_format' else 'ignored' end;
 end if;
 if cardinality(codes)<>1 or regexp_count(lower(t.description),'imn[[:space:]]*ch')<>1
 then return 'review_codes'; end if;
 if t.transfer_amount is null or t.transfer_amount<=0 or trunc(t.transfer_amount)<>t.transfer_amount
 then return 'review_amount'; end if;
 select (array_agg(distinct b.user_id))[1] into owner_id from public.bank_account_mapping b
 where b.account_number=t.account_number and b.is_active having count(distinct b.user_id)=1;
 if owner_id is null then return 'review_account'; end if;
 select (array_agg(e.id))[1],(array_agg(p.id))[1] into ev,member
 from public.expense_events e join public.expense_participants p on p.event_id=e.id
 where e.user_id=owner_id and right(e.id::text,5)=left(codes[1],5)
 and right(p.id::text,5)=right(codes[1],5)
 having count(*)=1 and bool_and(not p.is_owner);
 if ev is null then return 'review_member'; end if;
 perform 1 from public.expense_events where id=ev and user_id=owner_id for no key update;
 if not found then return 'review_member'; end if;
 payment_day:=(coalesce(t.transaction_date,now()) at time zone 'Asia/Ho_Chi_Minh')::date;
 if exists(select from public.repayments r where r.reference_no=t.sepay_id::text)
 then return 'already_credited'; end if;
 if nullif(trim(t.reference_code),'') is not null and exists(
   select from public.sepay_transactions x where x.account_number=t.account_number
    and x.reference_code=t.reference_code and x.sepay_id<>t.sepay_id and x.transfer_type='in'
 ) then return 'review_reference'; end if;
 if exists(select from public.repayments r where r.event_id=ev and r.participant_id=member
   and r.reference_no is null and r.amount=t.transfer_amount
   and (r.repayment_date=payment_day or r.created_at>=now()-interval '24 hours'))
 then return 'review_manual'; end if;
 select min(s.amount_due) into due from public.expense_splits s
 where s.event_id=ev and s.participant_id=member having count(*)=1;
 if due is null or t.transfer_amount+coalesce((select sum(amount) from public.repayments
   where event_id=ev and participant_id=member),0)>due then return 'review_balance'; end if;
 insert into public.repayments(event_id,participant_id,repayment_date,amount,payment_method,reference_no,note)
 values(ev,member,payment_day,t.transfer_amount,'transfer',t.sepay_id::text,'Tự động ghi nhận qua VietQR (SePay)');
 update public.expense_events set updated_at=now(),status=case when exists(
   select from public.expense_participants p where p.event_id=ev and not p.is_owner and
   (not exists(select from public.expense_splits s where s.event_id=ev and s.participant_id=p.id)
   or exists(select from public.expense_splits s where s.event_id=ev and s.participant_id=p.id and
    s.amount_due>coalesce((select sum(amount) from public.repayments where event_id=ev and participant_id=p.id),0)))
 ) then 'partial' else 'settled' end where id=ev;
 return 'credited';
end $$;
revoke all on function public.match_sepay_expense(public.sepay_transactions) from public,anon,authenticated,service_role;

-- Bank record, existing income trigger, repayment and reconciliation result commit together.
create or replace function public.receive_sepay_payment(tx jsonb) returns jsonb
language plpgsql security definer set search_path='' set timezone='Asia/Ho_Chi_Minh' as $$
declare t public.sepay_transactions;
begin
 if nullif(trim(tx->>'reference_code'),'') is not null then
   perform pg_advisory_xact_lock(hashtextextended(concat_ws(':','sepay',tx->>'account_number',tx->>'reference_code'),0));
 end if;
 insert into public.sepay_transactions(sepay_id,gateway,transaction_date,account_number,transfer_type,
   transfer_amount,accumulated,description,reference_code,raw_payload)
 values((tx->>'sepay_id')::bigint,tx->>'gateway',(tx->>'transaction_date')::timestamptz,
   tx->>'account_number',tx->>'transfer_type',(tx->>'transfer_amount')::numeric,
   (tx->>'accumulated')::numeric,tx->>'description',tx->>'reference_code',tx->'raw_payload')
 on conflict(sepay_id) do nothing returning * into t;
 if not found then
   select * into strict t from public.sepay_transactions where sepay_id=(tx->>'sepay_id')::bigint;
   return jsonb_build_object('transaction_id',t.id,'result','duplicate');
 end if;
 t.expense_result:=public.match_sepay_expense(t);
 update public.sepay_transactions set expense_result=t.expense_result where id=t.id;
 return jsonb_build_object('transaction_id',t.id,'result',t.expense_result);
end $$;
revoke all on function public.receive_sepay_payment(jsonb) from public,anon,authenticated;
grant execute on function public.receive_sepay_payment(jsonb) to service_role;
commit;
