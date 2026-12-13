const { test } = require('node:test');
const assert = require('node:assert/strict');
const { periodLine } = require('../lib/settlement-commission');
test('weekly payment fees, with and without commission', () => {
  const rows = [200,55,300,0,200,0,0].map(n => ({ commission: n ? 'Комиссия 1%: −'+n+',00 ₽' : '' }));
  assert.equal(periodLine(rows), '<b>Комиссия за период: −755,00 ₽</b>');
  assert.equal(periodLine([]), '<b>Комиссия за период: 0,00 ₽</b>');
  assert.equal(periodLine([{usd:{}}]), '<b>Комиссия за период: 0,00 $</b>');
});
test('currency totals are separate across legacy and current entries', () => {
  assert.equal(periodLine([{commission:'Комиссия 1% · 5,22 ₽'},{commission:'Комиссия: 🟢 0,50 $'}]), '<b>Комиссия за период: −5,22 ₽ · −0,50 $</b>');
});
