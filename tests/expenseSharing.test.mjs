import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
const [u, e, p, q] = Array.from({ length: 4 }, () => crypto.randomUUID());
const sql = async (s) => (await db.query(s)).rows[0];
try {
  await db.exec(`create schema realtime;
create table signals(topic text, payload jsonb);
create function realtime.send(jsonb,text,text,boolean) returns void language sql as $$insert into public.signals values($3,$1)$$;
create schema auth; create table auth.users(id uuid primary key);create role anon;create role authenticated;
create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$;
insert into auth.users values ('${u}');set test.uid='${u}';`);
  for (const file of ['shared_expenses', 'expense_sharing', 'expense_sharing'])
    await db.exec(readFileSync('supabase/' + file + '.sql', 'utf8'));
  await db.exec(`grant select on public.expense_events,public.expense_participants to authenticated;
insert into expense_events(id,user_id,title,total_amount,description) values('${e}','${u}','test',300,'secret');
insert into expense_participants(id,event_id,display_name) values ('${p}','${e}','A'),('${q}','${e}','B');
insert into expense_splits(event_id,participant_id,amount_due) values('${e}','${p}',100),('${e}','${q}',200);
set role authenticated;`);
  const { token: k } = await sql(
    `insert into expense_links(event_id,participant_id,expires_at,reports) values('${e}','${p}',now()+interval '1 day',true) returning token`,
  );
  const read = async () =>
    (await sql(`select read_expense_link('${k}') as result`)).result;
  await sql('set role anon');
  await assert.rejects(sql('select * from expense_links'));
  const a = await read();
  assert.equal(a.members.length, 1);
  assert.equal(a.description, null);
  assert.equal(a.total, null);
  const report = (id, v) =>
    sql(`select report_expense_payment('${k}','${id}',${v})`);
  await assert.rejects(report(q, 10));
  await assert.rejects(report(p, 101));
  await report(p, 40);
  await assert.rejects(report(p, 40));
  assert.equal((await read()).members[0].pending, true);
  await sql('set role authenticated');
  const { id } = await sql('select id from expense_reports');
  const resolve = () => sql(`select resolve_expense_report('${id}',true)`);
  await sql(`set test.uid='${crypto.randomUUID()}'`);
  await assert.rejects(resolve());
  await sql(`set test.uid='${u}'`);
  await resolve();
  await assert.rejects(resolve());
  assert.equal((await read()).members[0].history[0].amount, 40);
  await assert.rejects(report(p, 61));
  await sql(`update expense_links set revoked=true where token='${k}'`);
  assert.equal(await read(), null);
  await assert.rejects(report(p, 10));
  const group = await sql(
    `insert into expense_links(event_id,expires_at,names,amounts,payments) values('${e}',now()+interval '1 day',false,false,false) returning token`,
  );
  const expired = await sql(
    `insert into expense_links(event_id,expires_at) values('${e}',now()-interval '1 day') returning token`,
  );
  await sql('set role anon');
  const groupData = (
    await sql(`select read_expense_link('${group.token}') as data`)
  ).data;
  assert.equal(groupData.members.length, 2);
  for (const row of groupData.members) {
    assert.equal(row.name, null);
    assert.equal(row.due, null);
    assert.equal(row.history, null);
  }
  assert.equal(
    (await sql(`select read_expense_link('${expired.token}') as data`)).data,
    null,
  );
  await assert.rejects(
    sql(`select report_expense_payment('${group.token}','${p}',10)`),
  );
  await sql('reset role');
  assert.ok(
    (
      await sql(
        `select count(*) as n from signals where topic='expense:${a.signal}' and payload='{}'::jsonb`,
      )
    ).n > 2,
  );
  console.log('Expense sharing checks passed');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
}
await db.close();
