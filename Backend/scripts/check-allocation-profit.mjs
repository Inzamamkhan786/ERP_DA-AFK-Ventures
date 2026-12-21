// Run after npm run build with: node scripts/check-allocation-profit.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocate, hasPositiveProfit, pickVendor } from '../dist/shared/allocation.js';

const offer = (vendorId, whRate, position = 1, inventory = 100, tatDays = 5) => ({ vendorId, whRate, position, inventory, tatDays });

test('profit must be positive and calculable on a positive vendor cost', () => {
  assert.equal(hasPositiveProfit(310, 285), true);
  assert.equal(hasPositiveProfit(285.01, 285), true);
  for (const cost of [310, 311, 0, -5, null, NaN, Infinity]) {
    assert.equal(hasPositiveProfit(310, cost), false);
  }
  for (const price of [null, 0, -5, NaN, Infinity]) {
    assert.equal(hasPositiveProfit(price, 285), false);
  }
});

test('skips invalid and loss-making offers, then ranks profitable vendors by Wh TP, TAT and inventory', () => {
  const offers = [
    offer('missing', null), offer('zero', 0), offer('negative', -2), offer('loss', 311),
    offer('break-even', 310), offer('other', 290), offer('slower', 285, 1, 80, 7), offer('faster', 285, 2, 40, 3),
  ];
  assert.deepEqual(allocate(18, offers, 310), {
    allocations: [{ vendorId: 'faster', qty: 18, whRate: 285 }], shortfall: 0, manual: false,
  });
});

test('equal Wh TP and TAT go to the vendor with more inventory', () => {
  const offers = [offer('low', 200, 1, 10, 4), offer('high', 200, 2, 40, 4)];
  assert.equal(pickVendor(offers, 300).vendor?.vendorId, 'high');
});

test('equal Wh TP, TAT and inventory stay unassigned for a manual choice', () => {
  const offers = [offer('a', 200, 1, 25, 4), offer('b', 200, 2, 25, 4)];
  assert.deepEqual(allocate(18, offers, 300), { allocations: [], shortfall: 18, manual: true });
  assert.equal(pickVendor(offers, 300).manual, true);
});

test('keeps the entire quantity unassigned if no profit percentage is positive', () => {
  const offers = [offer('missing', null), offer('zero', 0), offer('equal', 285), offer('loss', 300)];
  for (const afkRate of [null, 0, 275, 285]) {
    assert.deepEqual(allocate(18, offers, afkRate), { allocations: [], shortfall: 18, manual: false });
  }
  assert.deepEqual(allocate(18, [], 310), { allocations: [], shortfall: 18, manual: false });
});

test('offers the full quantity to the winning vendor and leaves later vendors for its reply', () => {
  assert.deepEqual(allocate(100, [offer('best', 200, 1, 50), offer('next', 220, 2, 60)], 300), {
    allocations: [{ vendorId: 'best', qty: 100, whRate: 200 }], shortfall: 0, manual: false,
  });
});
