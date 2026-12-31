import test from 'node:test';
import assert from 'node:assert/strict';
import { withEntries } from '../services/debtBalance.ts';

const debt = { id: 'a', type: 'payable', original_amount: 200000, paid_amount: 0 };
const entry = (id, amount) => ({ id, debt_id: 'a', amount });

test('reverse direction and record repayment on the same debt', () => {
    const loan = withEntries(debt, [entry('1', 600000)]);
    assert.equal(loan.type, 'receivable');
    assert.equal(loan.remaining_amount, 400000);
    const result = withEntries(loan, [entry('2', -200000)]);
    assert.equal(result.type, 'receivable');
    assert.equal(result.remaining_amount, 200000);
    assert.deepEqual(withEntries(result, result.entries), result);
});

test('settle and reopen a debt with an existing payment', () => {
    const settled = withEntries({ ...debt, paid_amount: 50000 }, [entry('1', 150000)]);
    assert.equal(settled.status, 'completed');
    const reopened = withEntries(settled, [entry('2', -100000)]);
    assert.equal(reopened.type, 'payable');
    assert.equal(reopened.remaining_amount, 100000);
    assert.equal(reopened.status, 'partial');
});
