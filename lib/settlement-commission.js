'use strict';

// Older deposits show an unsigned fee. It is already deducted from the net amount.
function charge(text) {
  const match = String(text || '').match(/(\d[\d\s]*(?:[.,]\d{1,2})?)\s*([₽$])/u);
  if (!match) return null;
  const cents = Math.round(Number(match[1].replace(/\s/g, '').replace(',', '.')) * 100);
  return { currency: match[2] === '₽' ? 'RUB' : 'USD', cents };
}

function periodLine(entries) {
  const sums = { RUB: 0, USD: 0 };
  for (const entry of entries) {
    const fee = charge(entry.commission);
    if (fee) sums[fee.currency] += fee.cents;
  }
  const amounts = [];
  for (const [currency, symbol] of [['RUB', '₽'], ['USD', '$']]) {
    const value = sums[currency];
    if (value) amounts.push('−' + (value / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + symbol);
  }
  return '<b>Комиссия за период: ' + (amounts.join(' · ') || '0,00 ' + (entries.length && entries.every(e => e.usd && !e.rub) ? '$' : '₽')) + '</b>';
}
module.exports = { charge, periodLine };
