import React, { useState, useEffect } from 'react';
import { Debt, DebtPayment } from '../types';
import { supabase } from '../services/supabase.service';
import * as OfflineDB from '../services/offline.service';


interface DebtDetailProps {
    debt: Debt;
    onClose: () => void;
    onUpdate: (debt: Debt, entry: DebtPayment) => Promise<void>;
    onDelete: (id: string) => void;
}

/**
 * DebtDetail Component
 * Modal chi tiết khoản nợ với:
 * - Thông tin đầy đủ
 * - Form thanh toán từng phần
 * - Lịch sử dư nợ
 */
const DebtDetail: React.FC<DebtDetailProps> = ({ debt, onClose, onUpdate, onDelete }) => {
    const [payments, setPayments] = useState<DebtPayment[]>([]);
    const [isLoadingPayments, setIsLoadingPayments] = useState(true);
    const [showPaymentForm, setShowPaymentForm] = useState(false);
    const [paymentAmount, setPaymentAmount] = useState('');
    const [paymentDate, setPaymentDate] = useState(new Date().toISOString().split('T')[0]);
    const [paymentNote, setPaymentNote] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

    const isReceivable = debt.type === 'receivable';
    const [sign, setSign] = useState(1);
    const [saveError, setSaveError] = useState('');
    const openingSign = (debt.openingType ?? debt.type) === 'receivable' ? 1 : -1;
    const preview = (isReceivable ? 1 : -1) * debt.remaining_amount + sign * Number(paymentAmount);
    const history = [
        ...(debt.entries ?? []).slice().reverse(),
        ...payments.map(p => ({ ...p, amount: -openingSign * p.amount, note: p.note || 'Thanh toán' })),
        { id: 'opening', amount: openingSign * debt.original_amount, payment_date: debt.created_date, note: 'Số dư ban đầu' },
    ].sort((a, b) => b.payment_date.localeCompare(a.payment_date));

    // Load payment history
    useEffect(() => {
        const loadPayments = async () => {
            try {
                if (navigator.onLine) {
                    const { data, error } = await supabase
                        .from('debt_payments')
                        .select('*')
                        .eq('debt_id', debt.id)
                        .order('payment_date', { ascending: false });

                    if (error) throw error;

                    const mapped = data.map(p => ({
                        id: p.id,
                        debt_id: p.debt_id,
                        amount: parseFloat(p.amount),
                        payment_date: p.payment_date,
                        note: p.note
                    }));
                    setPayments(mapped);
                    // Cache payments in IndexedDB
                    for (const p of mapped) {
                        await OfflineDB.put('debt_payments', p);
                    }
                } else {
                    // Offline: filter from IndexedDB
                    const all = await OfflineDB.getAll<DebtPayment>('debt_payments');
                    setPayments(all.filter(p => p.debt_id === debt.id));
                }
            } catch (error) {
                console.error('Error loading payments:', error);
                // Fallback to IndexedDB
                const all = await OfflineDB.getAll<DebtPayment>('debt_payments');
                setPayments(all.filter(p => p.debt_id === debt.id));
            } finally {
                setIsLoadingPayments(false);
            }
        };

        loadPayments();
    }, [debt.id]);

    // Handle payment submission
    const handleAddPayment = async (e: React.FormEvent) => {
        e.preventDefault();

        const amount = Number(paymentAmount);
        if (isSubmitting || !Number.isSafeInteger(amount) || amount <= 0) return;
        setIsSubmitting(true);
        setSaveError('');
        try {
            await onUpdate(debt, {
                id: crypto.randomUUID(), debt_id: debt.id,
                amount: sign * amount, payment_date: paymentDate,
                note: paymentNote.trim() || undefined,
            });
            setShowPaymentForm(false);
            setPaymentAmount('');
            setPaymentNote('');
        } catch (error) {
            console.error('Error saving entry:', error);
            setSaveError('Không lưu được phát sinh. Kiểm tra kết nối và bảng debt_entries trên Supabase.');
        } finally {
            setIsSubmitting(false);
        }
    };

    // Handle delete
    const handleDelete = async () => {
        try {
            await onDelete(debt.id);
            onClose();
        } catch (error) {
            console.error('Error deleting debt:', error);
        }
    };

    // Status config
    const getStatusConfig = () => {
        switch (debt.status) {
            case 'completed':
                return { label: 'Đã trả hết', color: 'bg-emerald-100 text-emerald-700', icon: '✅' };
            case 'partial':
                return { label: 'Có phát sinh', color: 'bg-amber-100 text-amber-700', icon: '⏳' };
            default:
                return { label: 'Chưa trả', color: 'bg-gray-100 text-gray-700', icon: '📋' };
        }
    };

    const statusConfig = getStatusConfig();

    return (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4">
            <div className="bg-white w-full sm:max-w-lg sm:rounded-2xl rounded-t-2xl max-h-[95vh] overflow-y-auto">
                {/* Header */}
                <div className={`sticky top-0 p-4 flex items-center justify-between ${isReceivable ? 'bg-emerald-50' : 'bg-rose-50'
                    }`}>
                    <div className="flex items-center gap-2">
                        <span className="text-2xl">{isReceivable ? '📥' : '📤'}</span>
                        <div>
                            <h2 className="text-lg font-bold text-gray-800">{debt.person_name}</h2>
                            <p className="text-xs text-gray-500">
                                {debt.remaining_amount === 0 ? 'Hết nợ' : isReceivable ? 'Người này nợ mình' : 'Mình đang nợ'}
                            </p>
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-2 hover:bg-white/50 rounded-full transition-colors"
                    >
                        <svg className="w-5 h-5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div className="p-4 space-y-4">
                    {/* Amount Summary */}
                    <div className={`p-4 rounded-xl ${isReceivable ? 'bg-emerald-50' : 'bg-rose-50'}`}>
                        <div className="flex items-center justify-between mb-2">
                            <span className="text-sm text-gray-600">Số tiền còn lại</span>
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusConfig.color}`}>
                                {statusConfig.icon} {statusConfig.label}
                            </span>
                        </div>
                        <p className={`text-2xl font-bold ${isReceivable ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {debt.remaining_amount ? (isReceivable ? '+' : '−') : ''}{debt.remaining_amount.toLocaleString('vi-VN')}đ
                        </p>

                    </div>

                    {/* Details */}
                    <div className="card p-4 space-y-3">
                        <div className="flex justify-between text-sm">
                            <span className="text-gray-500">Ngày phát sinh</span>
                            <span className="font-medium">{new Date(debt.created_date).toLocaleDateString('vi-VN')}</span>
                        </div>
                        {debt.due_date && (
                            <div className="flex justify-between text-sm">
                                <span className="text-gray-500">Ngày đến hạn</span>
                                <span className="font-medium">{new Date(debt.due_date).toLocaleDateString('vi-VN')}</span>
                            </div>
                        )}
                        {debt.description && (
                            <div className="pt-2 border-t border-gray-100">
                                <p className="text-xs text-gray-500 mb-1">Ghi chú</p>
                                <p className="text-sm text-gray-700">{debt.description}</p>
                            </div>
                        )}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        {[1, -1].map(direction => (
                            <button key={direction} disabled={isSubmitting}
                                aria-pressed={showPaymentForm && sign === direction}
                                onClick={() => { setSign(direction); setShowPaymentForm(true); setSaveError(''); }}
                                className={`rounded-xl p-3 text-white font-semibold ${direction > 0 ? 'bg-emerald-600' : 'bg-rose-600'} ${showPaymentForm && sign !== direction ? 'opacity-50' : ''}`}>
                                {direction > 0 ? '+ Cho mượn' : '− Mình mượn'}
                                <span className="block text-xs font-normal">{direction > 0 ? 'hoặc mình trả nợ' : 'hoặc họ trả mình'}</span>
                            </button>
                        ))}
                    </div>
                    {showPaymentForm && (
                        <form onSubmit={handleAddPayment} className="card p-4 space-y-3">
                            {saveError && <p role="alert" className="text-sm text-rose-600">{saveError}</p>}
                            <div>
                                <label className="block text-sm text-gray-600 mb-1">Số tiền</label>
                                <input
                                    type="number"
                                    value={paymentAmount}
                                    onChange={(e) => setPaymentAmount(e.target.value)}
                                    placeholder="0"
                                    inputMode="numeric"
                                    min="1"
                                    className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500"
                                    required
                                />
                                <p className="text-xs text-gray-400 mt-1">
                                    Sau khi ghi: {preview === 0 ? 'Hết nợ' : (preview > 0 ? 'Họ nợ mình ' : 'Mình nợ họ ') + Math.abs(preview).toLocaleString('vi-VN') + 'đ'}
                                </p>
                            </div>

                            <div>
                                <label className="block text-sm text-gray-600 mb-1">Ngày phát sinh</label>
                                <input
                                    type="date"
                                    value={paymentDate}
                                    onChange={(e) => setPaymentDate(e.target.value)}
                                    className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500"
                                    required
                                />
                            </div>

                            <div>
                                <label className="block text-sm text-gray-600 mb-1">Ghi chú (tuỳ chọn)</label>
                                <input
                                    type="text"
                                    value={paymentNote}
                                    onChange={(e) => setPaymentNote(e.target.value)}
                                    placeholder="VD: Trả qua chuyển khoản..."
                                    className="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500"
                                />
                            </div>

                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowPaymentForm(false)}
                                    className="flex-1 py-2 border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50"
                                >
                                    Huỷ
                                </button>
                                <button
                                    type="submit"
                                    disabled={isSubmitting || !paymentAmount || parseFloat(paymentAmount) <= 0}
                                    className={`flex-1 py-2 rounded-lg text-white font-medium ${sign > 0 ? 'bg-emerald-600' : 'bg-rose-600'
                                        } disabled:opacity-50`}
                                >
                                    {isSubmitting ? 'Đang lưu...' : 'Xác nhận'}
                                </button>
                            </div>
                        </form>
                    )}

                    {/* Payment History */}
                    <div>
                        <h4 className="font-semibold text-gray-800 mb-3">Lịch sử dư nợ</h4>
                        {isLoadingPayments ? (
                            <div className="text-center py-4 text-gray-400">Đang tải...</div>
                        ) : history.length > 0 ? (
                            <div className="space-y-2">
                                {history.map(payment => (
                                    <div key={payment.id} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                                        <div>
                                            <p className={payment.amount > 0 ? 'font-medium text-emerald-600' : 'font-medium text-rose-600'}>
                                                {payment.amount > 0 ? '+' : ''}{Number(payment.amount).toLocaleString('vi-VN')}đ
                                            </p>
                                            <p className="text-xs text-gray-500">
                                                {new Date(payment.payment_date).toLocaleDateString('vi-VN')}
                                                {payment.note && ` • ${payment.note}`}
                                            </p>
                                        </div>
                                        <span className="text-emerald-500">✓</span>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="text-center py-4 text-gray-400 text-sm">
                                Chưa có thanh toán nào
                            </div>
                        )}
                    </div>

                    {/* Delete Button */}
                    <div className="pt-4 border-t border-gray-100">
                        {!showDeleteConfirm ? (
                            <button
                                onClick={() => setShowDeleteConfirm(true)}
                                className="w-full py-2 text-rose-600 hover:bg-rose-50 rounded-lg transition-colors text-sm"
                            >
                                🗑️ Xoá khoản nợ này
                            </button>
                        ) : (
                            <div className="flex gap-2">
                                <button
                                    onClick={() => setShowDeleteConfirm(false)}
                                    className="flex-1 py-2 border border-gray-200 rounded-lg text-gray-600"
                                >
                                    Huỷ
                                </button>
                                <button
                                    onClick={handleDelete}
                                    className="flex-1 py-2 bg-rose-600 text-white rounded-lg"
                                >
                                    Xác nhận xoá
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                {/* Safe area padding */}
                <div className="h-6 sm:hidden" />
            </div>
        </div>
    );
};

export default DebtDetail;
