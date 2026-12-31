import type { Debt, DebtPayment } from '../types';

export function withEntries(debt: Debt, changes: DebtPayment[]): Debt {
    const openingType = debt.openingType ?? debt.type;
    const byId = new Map((debt.entries ?? []).map(entry => [entry.id, entry]));
    for (const entry of changes) {
        if (entry.debt_id === debt.id) byId.set(entry.id, entry);
    }
    const entries = [...byId.values()];
    const initial = (openingType === 'receivable' ? 1 : -1) * (debt.original_amount - debt.paid_amount);
    const balance = entries.reduce((sum, entry) => sum + Number(entry.amount), initial);
    return {
        ...debt, openingType, entries,
        type: balance === 0 ? openingType : balance > 0 ? 'receivable' : 'payable',
        remaining_amount: Math.abs(balance),
        status: balance === 0 ? 'completed' : entries.length || debt.paid_amount ? 'partial' : 'pending',
    };
}
