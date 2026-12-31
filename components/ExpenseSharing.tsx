import React, { useState, useEffect, useRef } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { Capacitor } from '@capacitor/core';
import { supabase } from '../services/supabase.service';
import type { ExpenseEvent, ExpenseParticipant } from '../types';
import { POPULAR_BANKS, getOfficialBankId } from './SharedExpenseDetail';

const money = (v: number) => v.toLocaleString('vi-VN') + ' ₫';
const date = (v: string) => new Date(v).toLocaleDateString('vi-VN');
const primary =
  'rounded-xl bg-blue-600 text-white px-4 py-3 font-semibold disabled:opacity-50';
const secondary = 'rounded-xl bg-blue-50 text-blue-800 px-3 py-2 font-semibold';
const field = 'w-full border rounded-xl p-3 bg-white';
const panel = 'bg-white p-5 rounded-2xl shadow-sm space-y-3';
type Bank = { bankId: string; accountNo: string; accountName: string };
type Member = {
  id: string;
  name: string | null;
  owner: boolean;
  due: number | null;
  visible: boolean;
  history: { date: string; amount: number }[] | null;
  pending: boolean;
  memo: string;
};
type Summary = {
  signal: string;
  title: string;
  date: string;
  deadline: string;
  total: number | null;
  description: string;
  receipt: string;
  bank: Bank | null;
  reports: boolean;
  individual: boolean;
  members: Member[];
};
const paid = (p: Member) =>
  p.history?.reduce((sum, r) => sum + r.amount, 0) ?? 0;
const left = (p: Member) => Math.max(0, (p.due ?? 0) - paid(p));

function useRefresh(fetchData: () => Promise<void>, key: string) {
  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function run() {
      if (!document.hidden) await fetchData();
      if (!stopped) timer = window.setTimeout(run, 10000);
    }
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [key]);
}
export function usePendingReports(active: boolean) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  useRefresh(async () => {
    if (!active) return;
    const { data } = await supabase
      .from('expense_reports')
      .select('event_id')
      .eq('resolved', false);
    if (!data) return;
    const next: Record<string, number> = {};
    for (const row of data) next[row.event_id] = (next[row.event_id] || 0) + 1;
    setCounts(next);
  }, String(active));
  return counts;
}
async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    alert('Đã sao chép');
  } catch {
    prompt('Sao chép nội dung', value);
  }
}
async function send(text: string, url: string) {
  if (navigator.share) {
    try {
      await navigator.share({ text, url });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  await copy(text + ' ' + url);
}
function download(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
}
function Transfer({
  p,
  bank,
  allow,
  token,
  refresh,
}: {
  key?: string;
  p: Member;
  bank: Bank | null;
  allow: boolean;
  token: string;
  refresh: () => Promise<void>;
}) {
  const [value, setValue] = useState(String(left(p)));
  const [busy, setBusy] = useState(false);
  const amount = Number(value);
  const valid = Number.isSafeInteger(amount) && amount > 0 && amount <= left(p);
  const qr =
    bank && valid
      ? 'https://img.vietqr.io/image/' +
        getOfficialBankId(bank.bankId) +
        '-' +
        bank.accountNo +
        '-compact2.png?amount=' +
        amount +
        '&addInfo=' +
        encodeURIComponent(p.memo) +
        '&accountName=' +
        encodeURIComponent(bank.accountName)
      : '';
  async function report() {
    if (
      !valid ||
      !confirm('Bạn đã chuyển ' + money(amount) + ' cho khoản này?')
    )
      return;
    setBusy(true);
    const { error } = await supabase.rpc('report_expense_payment', {
      k: token,
      member: p.id,
      paid: amount,
    });
    if (error)
      alert('Chưa gửi được. Kiểm tra kết nối, số dư và thông báo đang chờ.');
    await refresh();
    setBusy(false);
  }
  if (p.pending)
    return (
      <p className={panel}>
        Đã báo chuyển tiền · Đang chờ người chi hộ xác nhận.
      </p>
    );
  return (
    <section className={panel}>
      <h2 className="font-bold text-lg">Còn phải trả · {money(left(p))}</h2>
      <label className="block">
        Số tiền lần này (đồng)
        <input
          className={field}
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
        />
      </label>
      {!valid && (
        <p className="text-red-700">Nhập từ 1 đến {money(left(p))}.</p>
      )}
      {bank && (
        <>
          <p>
            {bank.bankId} · {bank.accountName}
          </p>
          <button className={secondary} onClick={() => copy(bank.accountNo)}>
            {bank.accountNo} · Sao chép
          </button>
          <button className={secondary} onClick={() => copy(p.memo)}>
            {p.memo} · Sao chép
          </button>
          {qr && (
            <>
              <img
                className="mx-auto max-w-full w-72"
                src={qr}
                alt="VietQR chuyển khoản"
                referrerPolicy="no-referrer"
              />
              <button
                className={secondary}
                onClick={async () => {
                  try {
                    const res = await fetch(qr);
                    if (!res.ok) throw Error();
                    const u = URL.createObjectURL(await res.blob());
                    download(u, 'VietQR.png');
                    setTimeout(() => URL.revokeObjectURL(u), 5000);
                  } catch {
                    window.open(qr, '_blank', 'noopener');
                  }
                }}
              >
                Tải VietQR
              </button>
            </>
          )}
          <p className="text-xs text-slate-500">
            Kiểm tra người nhận trong ứng dụng ngân hàng và giữ nguyên nội dung
            chuyển khoản.
          </p>
        </>
      )}
      {allow && (
        <button
          className={primary + ' w-full'}
          disabled={busy || !valid}
          onClick={report}
        >
          Tôi đã chuyển khoản
        </button>
      )}
    </section>
  );
}
export function PublicExpense({ token }: { token: string; key?: string }) {
  const [data, setData] = useState<Summary | null>(null);
  const [message, setMessage] = useState('Đang tải khoản chi…');
  const [selected, choose] = useState('');
  const seq = useRef(0);
  async function refresh() {
    const n = ++seq.current;
    const result = await supabase.rpc('read_expense_link', { k: token });
    if (n !== seq.current) return;
    setData(result.data);
    setMessage(
      result.error
        ? 'Không tải được khoản chi. Đang thử lại…'
        : 'Liên kết không hợp lệ, đã hết hạn hoặc đã bị thu hồi.',
    );
  }
  useRefresh(refresh, token);
  useEffect(() => {
    if (!data?.signal) return;
    let timer: number | undefined;
    const channel = supabase
      .channel('expense:' + data.signal)
      .on('broadcast', { event: 'refresh' }, () => {
        if (timer !== undefined) return;
        timer = window.setTimeout(() => {
          timer = undefined;
          void refresh();
        }, 500);
      })
      .subscribe();
    return () => {
      clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [data?.signal, token]);
  if (!data) return <main className="p-8 text-center">{message}</main>;
  const rows = data.members || [];
  const others = rows.filter((p) => !p.owner);
  const due = others.reduce((sum, p) => sum + (p.due ?? 0), 0);
  const remaining = others.reduce((sum, p) => sum + left(p), 0);
  const current = data.individual
    ? others[0]
    : others.find((p) => p.id === selected);
  return (
    <main className="min-h-screen bg-slate-100 p-4 text-sm text-slate-800">
      <article className="max-w-lg mx-auto space-y-4 pb-12">
        <header className="rounded-3xl bg-gradient-to-br from-blue-700 to-indigo-900 text-white p-6 space-y-3">
          <p className="font-semibold">
            IMoney · {data.individual ? 'Phần của bạn' : 'Khoản chi nhóm'}
          </p>
          <h1 className="text-xl font-bold break-words">{data.title}</h1>
          <p>
            {date(data.date)}{' '}
            {data.deadline && ' · Hạn trả ' + date(data.deadline)}
          </p>
          {(data.total ?? current?.due) != null && (
            <p className="text-3xl font-bold">
              {money(data.total ?? current!.due!)}
            </p>
          )}
          {others[0]?.visible && due > 0 && (
            <>
              <progress
                className="w-full accent-emerald-400"
                max={due}
                value={due - remaining}
              />
              <p>
                {data.individual ? 'Đã trả' : 'Đã thu'} {money(due - remaining)}{' '}
                · Còn {money(remaining)}
              </p>
            </>
          )}
        </header>
        {(data.description || data.receipt) && (
          <section className={panel}>
            <h2 className="font-bold">Chi tiết khoản chi</h2>
            <p className="whitespace-pre-wrap break-words">
              {data.description}
            </p>
            {data.receipt && (
              <img
                src={data.receipt}
                referrerPolicy="no-referrer"
                alt="Hóa đơn"
                className="w-full rounded-xl"
              />
            )}
          </section>
        )}
        <section className={panel}>
          <h2 className="font-bold">
            {data.individual
              ? 'Chi tiết của bạn'
              : 'Thành viên · ' + rows.length}
          </h2>
          {rows.map((p, i) => (
            <div key={p.id} className="border-t pt-3">
              <div className="flex justify-between gap-2">
                <strong>{p.name || 'Thành viên ' + (i + 1)}</strong>
                {p.due != null && money(p.due)}
              </div>
              {p.owner
                ? 'Người chi hộ'
                : p.visible && (
                    <div
                      className={
                        left(p) ? 'text-amber-700' : 'text-emerald-700'
                      }
                    >
                      {!left(p)
                        ? 'Đã trả đủ'
                        : p.pending
                          ? 'Chờ xác nhận'
                          : paid(p)
                            ? 'Còn ' + money(left(p))
                            : 'Chưa trả'}
                      {p.history?.length && (
                        <details>
                          <summary>Lịch sử hoàn trả</summary>
                          {p.history.map((r, j) => (
                            <p key={j}>
                              {date(r.date)} · {money(r.amount)}
                            </p>
                          ))}
                        </details>
                      )}
                    </div>
                  )}
            </div>
          ))}
        </section>
        {(data.bank || data.reports) && !data.individual && (
          <select
            aria-label="Bạn là ai?"
            value={selected}
            className={field}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Chọn tên của bạn để thanh toán</option>
            {rows.map(
              (p, i) =>
                !p.owner &&
                left(p) > 0 && (
                  <option key={p.id} value={p.id}>
                    {p.name || 'Thành viên ' + (i + 1)}
                  </option>
                ),
            )}
          </select>
        )}
        {current && left(current) > 0 && (data.bank || data.reports) && (
          <Transfer
            key={current.id + ':' + left(current)}
            p={current}
            token={token}
            bank={data.bank}
            allow={data.reports}
            refresh={refresh}
          />
        )}
        <p className="text-center text-slate-500 text-xs">
          Tự cập nhật mỗi 10 giây
        </p>
      </article>
    </main>
  );
}
type Link = {
  token: string;
  participant_id: string | null;
  expires_at: string;
  bank: Bank | null;
};
type Report = {
  id: string;
  participant_id: string;
  amount: number;
  created_at: string;
};
const labels = {
  names: 'Tên thành viên',
  amounts: 'Số tiền từng người',
  payments: 'Tiến độ và lịch sử hoàn trả',
  details: 'Chi tiết và ghi chú',
  receipt: 'Ảnh hóa đơn',
  reports: 'Cho phép báo chuyển khoản',
  bank: 'Thông tin ngân hàng và VietQR',
};
const linkUrl = (k: string) =>
  (Capacitor.isNativePlatform()
    ? 'https://levanthoqnuk40.github.io/imoney/'
    : location.origin + location.pathname) +
  '#/expense/' +
  k;
function LinkActions({
  link,
  label,
  title,
  revoke,
}: {
  key?: string;
  link: Link;
  label: string;
  title: string;
  revoke: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const url = linkUrl(link.token);
  return (
    <div className="space-y-2 border-t pt-3">
      <p className="font-semibold">
        {label} · Hết hạn {new Date(link.expires_at).toLocaleString('vi-VN')}
      </p>
      {link.bank && (
        <p>
          {link.bank.bankId} · {link.bank.accountNo} · {link.bank.accountName}
        </p>
      )}
      <input aria-label="Liên kết" className={field} readOnly value={url} />
      <div className="flex flex-wrap gap-2">
        <a
          className={secondary}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Xem trước
        </a>
        <button className={secondary} onClick={() => copy(url)}>
          Sao chép
        </button>
        <button className={secondary} onClick={() => send(title, url)}>
          Chia sẻ
        </button>
        <button
          className={secondary}
          onClick={() =>
            send(
              'Nhắc thanh toán “' +
                title +
                '”. Bạn kiểm tra số tiền còn lại và chuyển giúp mình nhé. Nếu đã trả, bạn bỏ qua tin này.',
              url,
            )
          }
        >
          Nhắc thanh toán
        </button>
        <button
          className={secondary}
          onClick={() => download(canvas.current!.toDataURL(), 'IMoney.png')}
        >
          Tải QR liên kết
        </button>
        <QRCodeCanvas
          className="hidden"
          ref={canvas}
          value={url}
          size={600}
          marginSize={4}
        />
        <button className="text-red-700 px-2" onClick={revoke}>
          Thu hồi
        </button>
      </div>
    </div>
  );
}
export function ShareManager({
  event,
  members,
  reload,
  close,
}: {
  event: ExpenseEvent;
  members: ExpenseParticipant[];
  reload: () => Promise<void>;
  close: () => void;
}) {
  const [links, setLinks] = useState<Link[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [member, setMember] = useState('');
  const [days, setDays] = useState(7);
  const [options, setOptions] = useState({
    names: true,
    amounts: true,
    payments: true,
    receipt: false,
    details: false,
    reports: true,
    bank: false,
  });
  const [bank, setBank] = useState<Bank>(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem('imoney_bank_info') || 'null',
      );
      if (saved) return { ...saved, bankId: getOfficialBankId(saved.bankId) };
    } catch {}
    return { bankId: 'MB', accountName: '', accountNo: '' };
  });
  const seq = useRef(0);
  const section = useRef<HTMLDivElement>(null);
  async function refresh() {
    const n = ++seq.current;
    const [l, r] = await Promise.all([
      supabase
        .from('expense_links')
        .select('token,participant_id,expires_at,bank')
        .eq('event_id', event.id)
        .eq('revoked', false)
        .gt('expires_at', new Date().toISOString()),
      supabase
        .from('expense_reports')
        .select('*')
        .eq('event_id', event.id)
        .eq('resolved', false),
    ]);
    if (n !== seq.current) return;
    if (l.error || r.error) {
      setError(
        'Không tải được chia sẻ. Kiểm tra kết nối và cấu hình expense_sharing.sql.',
      );
      return;
    }
    setLinks(l.data);
    setReports(r.data);
    setError('');
  }
  useRefresh(refresh, event.id);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch {
      alert(
        'Không thực hiện được. Kiểm tra đồng bộ khoản chi và tải lại dữ liệu.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function create() {
    if (
      options.bank &&
      (!/^\d{4,24}$/.test(bank.accountNo) ||
        !bank.accountName.trim() ||
        !POPULAR_BANKS.some((b) => b.id === bank.bankId))
    )
      return alert('Kiểm tra ngân hàng, số tài khoản và tên người nhận.');
    await run(async () => {
      const { data } = await supabase
        .from('expense_links')
        .insert({
          ...options,
          event_id: event.id,
          participant_id: member || null,
          expires_at: new Date(Date.now() + days * 86400000).toISOString(),
          bank: options.bank ? bank : null,
        })
        .select('token')
        .single()
        .throwOnError();
      if (options.bank)
        localStorage.setItem('imoney_bank_info', JSON.stringify(bank));
      setLatest(data.token);
    });
    section.current?.scrollIntoView({ behavior: 'smooth' });
  }
  const [latest, setLatest] = useState('');
  const name = (id: string) =>
    members.find((p) => p.id === id)?.display_name || 'Thành viên';
  return (
    <div
      className="fixed inset-0 z-[100] bg-slate-950/60 flex items-center justify-center p-3"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Chia sẻ khoản chi"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-3xl bg-white text-sm text-slate-800 overflow-y-auto max-h-[90dvh]"
      >
        <div className="sticky top-0 bg-white p-5 border-b flex justify-between gap-3">
          <div>
            <h2 className="font-bold text-lg">Chia sẻ khoản chi</h2>
            {event.title}
          </div>
          <button className={secondary} onClick={close}>
            Đóng
          </button>
        </div>
        <div className="space-y-4 p-5">
          {error && (
            <p role="alert" className="text-red-700">
              {error}
            </p>
          )}
          {reports.map((r) => (
            <div key={r.id} className="rounded-xl bg-amber-50 p-3 space-y-2">
              <strong>
                {name(r.participant_id)} báo đã chuyển {money(r.amount)}
              </strong>
              <p>
                {new Date(r.created_at).toLocaleString('vi-VN')} · Kiểm tra sao
                kê và SePay trước khi xác nhận.
              </p>
              {[true, false].map((accept) => (
                <button
                  key={String(accept)}
                  disabled={busy}
                  className={secondary}
                  onClick={() => {
                    if (
                      accept &&
                      !confirm(
                        'Đã nhận tiền và giao dịch này chưa được ghi nhận?',
                      )
                    )
                      return;
                    void run(async () => {
                      await supabase
                        .rpc('resolve_expense_report', { report: r.id, accept })
                        .throwOnError();
                      await reload();
                    });
                  }}
                >
                  {accept ? 'Xác nhận đã nhận' : 'Bỏ qua'}
                </button>
              ))}
            </div>
          ))}
          <label className="block font-semibold">
            Tạo liên kết cho
            <select
              className={field}
              value={member}
              onChange={(e) => {
                setMember(e.target.value);
                setOptions((o) => ({ ...o, details: false, receipt: false }));
              }}
            >
              <option value="">Cả nhóm</option>
              {members.map((p) => (
                <option value={p.id} key={p.id}>
                  Riêng {p.display_name}
                </option>
              ))}
            </select>
          </label>
          <p className="text-slate-500">
            Ai có liên kết đều xem được nội dung đã chọn.{' '}
            {member
              ? 'Chỉ hiện phần của người này. Hóa đơn và ghi chú có thể chứa thông tin cả nhóm.'
              : 'Thành viên có thể chọn tên bất kỳ khi báo chuyển khoản.'}
          </p>
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
            <label
              className="flex items-center justify-between gap-3"
              key={key}
            >
              {labels[key]}
              <input
                type="checkbox"
                className="w-5 h-5"
                checked={options[key]}
                disabled={
                  (key === 'payments' && !options.amounts) ||
                  (['reports', 'bank'].includes(key) && !options.payments) ||
                  (key === 'receipt' && !event.receipt_url) ||
                  (key === 'details' && !event.description)
                }
                onChange={(e) => {
                  const checked = e.target.checked;
                  setOptions({
                    ...options,
                    [key]: checked,
                    ...(!checked && (key === 'amounts' || key === 'payments')
                      ? { payments: false, reports: false, bank: false }
                      : {}),
                  });
                }}
              />
            </label>
          ))}
          {options.bank && (
            <div className="space-y-2">
              <select
                className={field}
                aria-label="Ngân hàng"
                value={bank.bankId}
                onChange={(e) => setBank({ ...bank, bankId: e.target.value })}
              >
                {POPULAR_BANKS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <input
                className={field}
                placeholder="Số tài khoản"
                inputMode="numeric"
                value={bank.accountNo}
                onChange={(e) =>
                  setBank({ ...bank, accountNo: e.target.value.trim() })
                }
              />
              <input
                className={field}
                placeholder="Tên chủ tài khoản"
                value={bank.accountName}
                onChange={(e) =>
                  setBank({
                    ...bank,
                    accountName: e.target.value.toUpperCase(),
                  })
                }
              />
              <p className="text-xs">
                VietQR.io nhận thông tin chuyển khoản để tạo mã. Tài khoản được
                lưu trên máy và cố định theo từng liên kết.
              </p>
            </div>
          )}
          <select
            aria-label="Thời hạn"
            className={field}
            value={days}
            onChange={(e) => setDays(+e.target.value)}
          >
            {[1, 3, 7, 14, 30].map((d) => (
              <option key={d} value={d}>
                Hết hạn sau {d} ngày
              </option>
            ))}
          </select>
          <button
            disabled={busy || !!error}
            className={primary + ' w-full'}
            onClick={create}
          >
            Tạo liên kết mới
          </button>
          <div ref={section} className="space-y-3 scroll-mt-24">
            <h3 className="font-bold">Liên kết đang dùng ({links.length})</h3>
            {[...links]
              .sort(
                (a, b) =>
                  Number(b.token === latest) - Number(a.token === latest),
              )
              .map((l) => (
                <LinkActions
                  key={l.token}
                  link={l}
                  title={event.title}
                  label={l.participant_id ? name(l.participant_id) : 'Cả nhóm'}
                  revoke={() => {
                    if (confirm('Thu hồi liên kết này?'))
                      void run(async () => {
                        await supabase
                          .from('expense_links')
                          .update({ revoked: true })
                          .eq('token', l.token)
                          .throwOnError();
                      });
                  }}
                />
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}
