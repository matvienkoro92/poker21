const test = require('node:test');
const assert = require('node:assert/strict');
const { availability, reconcile } = require('../lib/requisite-overview');

test('available principal includes reservations and request maximum', () => {
  const items = [{ owner: { chatId: 'a' }, amountCents: 100000, status: 'paid', currency: 'rub' }];
  const result = availability(0, 202000, items, 'a');
  assert.equal(result.reserved, 100000);
  assert.equal(result.available, 102000);
  assert.equal(availability(0, 0, [], 'a').available, 0);
  for (let cents = 0; cents < 500; cents++) {
    const { available } = availability(cents, 0, [], 'a');
    assert.equal(available,cents);
  }
  assert.equal(availability(4000000, 0, [], 'a').perRequest, 3000000);
});

test('reconciliation follows signed transfers and identifies wrong commissions or missing history', () => {
  const item = { id: 'deal', status: 'confirmed', currency: 'rub', amountCents: 10000, owner: { chatId: 'a' }, payer: { chatId: 'b' }, balanceOperation: { ownerDeltaCents: -10100, payerDeltaCents: 9900, feeCents: 100 } };
  const accounts = [{ id: 'a', name: 'A', balance: 0, transfers: [{ operationId: 'move', rub: { cents: 10100 } }], mainHistory: [{ operationId: 'move', comment: 'Перенос из баланса реквизитов', rub: { cents: -10100 } }] }, { id: 'b', name: 'B', balance: 9900, transfers: [], mainHistory: [] }];
  assert.deepEqual(reconcile([item], accounts), []);
  assert.ok(reconcile([{ ...item, balanceOperation: { ...item.balanceOperation, feeCents: 99 } }], accounts).some(s => s.includes('комиссия')));
  assert.ok(reconcile([item], [{ ...accounts[0], mainHistory: [] }, accounts[1]]).some(s => s.includes('Перенос')));
  assert.ok(reconcile([item], [{ ...accounts[0], balance: 100 }, accounts[1]]).some(s => s.includes('по истории')));
});

test('signed main balance adjusts placement room before reservations and request cap', () => {
  const { placementRoom } = require('../lib/requisite-overview');
  const room = (main, reserved = 0) => placementRoom(490000, 1000000, reserved, main);
  assert.equal(room(1000000).available, 2490000);
  assert.equal(room(-500000).available, 990000);
  assert.equal(room(1000000, 500000).available, 1990000);
  assert.equal(room(-2000000).available, 0);
  assert.equal(room(2000000).perRequest, 3000000);
  assert.throws(() => room(NaN));
});
