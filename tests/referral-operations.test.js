const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../lib/api-handlers/telegram-report-webhook'), 'utf8');

test('Antireg counts internal deals once and keeps referral credits out of the operations export', async () => {
  const ids = ['680649','342648','535731','180213'];
  const times = [999,1000,1999,2000];
  const context = vm.createContext({
    ledgerAccount: String, PAYMENT_DETAILS_INDEX_KEY: 'index',
    scanRedisKeys: async (pattern, name) => {
      if (name === 'refs.history') return [...times,1000];
      if (name === 'refs.commission.keys') return ['fees'];
      return ids.map(id => pattern.slice(0,-1) + 'club-' + id);
    },
    redisPipeline: async (commands, {context}) => commands.map(([,key], i) => {
      if (context === 'refs.bindings') return {result:null};
      if (context === 'refs.transfers') return {result:[2000,1000].map(timestamp => JSON.stringify({
        timestamp, comment:'Перенос в основной баланс', operationId:'cabinet:'+timestamp+':'+i,
        rub:{cents:[8650000,-1683000,-866000,-198000][i]},
      }))};
      if (context === 'refs.commission') return {result:times.map(at => JSON.stringify({
        at, child:ids[1], currency:'rub', credit:125,
      }))};
      assert.equal(context,'refs.payments');
      return {result:JSON.stringify({confirmedAt:key, status:'confirmed', id:key, amountCents:15125,
        owner:{chatId:'club-'+ids[0]}, payer:{chatId:'club-'+ids[1]}})};
    }),
  });
  vm.runInContext(source.slice(source.indexOf('async function referralRequisiteSummary'),source.indexOf('async function sendAllPaymentBalances')),context);
  const report = {};
  const text = await context.referralRequisiteSummary(report);
  assert.match(text,/-59030 ₽ итого/);
  assert.match(text,/Всего сделок: 2/);
  assert.match(text,/Реф комиссия итого: 2,5 ₽/);
  assert.deepEqual(Array.from(report.rows, row => Array.from(row).slice(1)), [
    ['1000','клуб 13','Кампашка',151.25], ['1999','клуб 13','Кампашка',151.25],
  ]);
});
