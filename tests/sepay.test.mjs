import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const db = new PGlite();
const [u, e, p, q] = Array.from({ length: 4 }, () => crypto.randomUUID());
const memo = (id) => 'IMN CH ' + e.slice(-5) + id.slice(-5);
const query = async (s, args = []) => (await db.query(s, args)).rows[0];
try {
  await db.exec(`create schema auth;create role service_role;create role anon;create role authenticated;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql as $$ select '${u}'::uuid $$;
insert into auth.users values('${u}');
create table bank_account_mapping(account_number text,user_id uuid,is_active boolean);
insert into bank_account_mapping values('123','${u}',true);
create table sepay_transactions(id uuid primary key default gen_random_uuid(),sepay_id bigint unique,gateway varchar,transaction_date timestamptz,account_number varchar,transfer_type varchar,transfer_amount numeric,accumulated numeric,description text,reference_code varchar,raw_payload jsonb,processed boolean default false);
create table transactions(id uuid primary key default gen_random_uuid(),user_id uuid,type varchar,amount numeric,category varchar,description text,transaction_date date,currency varchar,source varchar,sepay_transaction_id uuid unique references sepay_transactions(id));
-- Legacy trigger used unqualified relations and fails when the new RPC sets search_path to ''.
create function public.process_sepay_transaction() returns trigger language plpgsql security definer as $
begin
  perform 1 from bank_account_mapping where account_number=new.account_number and is_active;
  return new;
end $;
create trigger trigger_process_sepay_transaction after insert on public.sepay_transactions
for each row execute function public.process_sepay_transaction();`);
  for (const file of [
    'shared_expenses',
    'expense_sharing',
    'sepay_reconciliation',
    'sepay_reconciliation',
  ])
    await db.exec(readFileSync('supabase/' + file + '.sql', 'utf8'));
  await db.exec(`insert into expense_events(id,user_id,title,total_amount) values('${e}','${u}','test',300);
insert into expense_participants(id,event_id,display_name) values ('${p}','${e}','A'),('${q}','${e}','B');
insert into expense_splits(event_id,participant_id,amount_due) values('${e}','${p}',100),('${e}','${q}',200);
insert into expense_links(event_id,expires_at,reports) values('${e}',now()+interval '1 day',true);`);
  const { token } = await query('select token from expense_links');
  const pay = async (id, member, amount, extra = {}) =>
    (
      await query('select receive_sepay_payment($1) as data', [
        JSON.stringify({
          sepay_id: id,
          account_number: '123',
          transfer_amount: amount,
          description: 'QR ' + memo(member).toUpperCase() + '-bank',
          transfer_type: 'in',
          reference_code: 'ref' + id,
          ...extra,
        }),
      ])
    ).data.result;
  await query('set role anon');
  await assert.rejects(pay(1, p, 40), /permission denied/);
  await query('set role authenticated');
  await assert.rejects(pay(1, p, 40), /permission denied/);
  await query('set role service_role');
  assert.equal(await pay(1, p, 40), 'credited');
  assert.equal(await pay(1, p, 40), 'duplicate');
  assert.equal(await pay(1, q, 40), 'duplicate');
  assert.equal(
    await pay(2, p, 40, { reference_code: 'ref1' }),
    'review_reference',
  );
  assert.equal(await pay(3, p, 61), 'review_balance');
  assert.equal(
    await pay(4, p, 10, { account_number: '456' }),
    'review_account',
  );
  assert.equal(await pay(5, p, 10, { transfer_type: 'out' }), 'ignored');
  assert.equal(
    await pay(6, p, 10, { description: memo(p) + ' ' + memo(q) }),
    'review_codes',
  );
  assert.equal(
    await pay(7, p, 10, { description: memo(p) + 'F' }),
    'review_format',
  );
  await query('reset role');
  const ledger = (id) => query(
    'select count(t.id)::int as ledger_count, min(t.type) as type, min(t.amount)::int as amount, bool_and(s.processed) as processed from public.sepay_transactions s left join public.transactions t on t.sepay_transaction_id=s.id where s.sepay_id=$1', [id],
  );
  assert.deepEqual(await ledger(1), { ledger_count: 1, type: 'income', amount: 40, processed: true });
  assert.deepEqual(await ledger(5), { ledger_count: 1, type: 'expense', amount: 10, processed: true });
  assert.deepEqual(await ledger(4), { ledger_count: 0, type: null, amount: null, processed: false });
  const manual = () =>
    query(
      `insert into repayments(event_id,participant_id,amount) values('${e}','${p}',40)`,
    );
  await assert.rejects(manual(), /Possible duplicate/);
  const report = async (amount) =>
    query(`select report_expense_payment('${token}','${q}',${amount})`);
  const accept = () =>
    query(
      'select resolve_expense_report(id,true) from expense_reports where not resolved',
    );
  await report(50);
  await accept();
  assert.equal(await pay(8, q, 50), 'review_manual');
  await report(30);
  assert.equal(await pay(9, q, 30), 'credited');
  assert.equal(
    (
      await query(
        'select count(*)::int n from expense_reports where not resolved',
      )
    ).n,
    0,
  );
  await accept();
  const collision = crypto.randomUUID().slice(0, -5) + q.slice(-5);
  await query(
    `insert into expense_participants(id,event_id,display_name) values('${collision}','${e}','C')`,
  );
  assert.equal(await pay(10, q, 20), 'review_member');
  await query(`delete from expense_participants where id='${collision}'`);
  assert.equal(await pay(11, q, 120), 'credited');
  assert.equal(
    (await query('select status from expense_events')).status,
    'partial',
  );
  assert.equal(await pay(12, p, 60), 'credited');
  assert.equal(
    (await query('select status from expense_events')).status,
    'settled',
  );
  assert.equal(
    (await query('select sum(amount)::int total from repayments')).total,
    300,
  );
  assert.equal(
    (await query('select count(*)::int n from sepay_transactions')).n,
    12,
  );
} finally {
  await db.close();
}
