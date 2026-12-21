const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../lib/api-handlers/telegram-report-webhook'), 'utf8');

test('Antireg counts internal deals once and keeps referral credits out of the operations export', async () => {
  const ids = ['999','888','777','666'];
  const times = [999,1000,1999,2000];
  const state = {clubs:Object.fromEntries(ids.map(id => [id, {referralRules:id === ids[0] ? [] : [{parent:ids[0]}]}]))};
  const names = new Map(ids.map((id,i) => [id,['Кампашка','клуб 13','Новый клуб','ГК покер'][i]]));
  const context = vm.createContext({
    require: name => name === '../club-team' ? {clubDirectory:()=>names} : require('../lib/club-referrals'),
    ANTIREG_REPORT_CHAT_ID:'group', clubBindingKey:id=>'binding:'+id, escapeTelegramHtml:String,
    ledgerAccount: String, PAYMENT_DETAILS_INDEX_KEY: 'index',
    scanRedisKeys: async (pattern, name) => {
      if (name === 'refs.history') return [...times,1000];

      return ids.map(id => pattern.slice(0,-1) + 'club-' + id);
    },
    redisPipeline: async (commands, {context}) => commands.map(([,key], i) => {
      if (context === 'refs.directory') return {result:JSON.stringify(i ? state : {type:'club',clubId:ids[0]})};
      if (context === 'refs.commission') assert.equal(key,'poker21:club-referrals:999:history');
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
  assert.match(text,/Новый клуб/);
  state.clubs['888'].referralRules.push({parent:'777'});
  state.clubs['777'].referralRules.push({parent:''});
  const updated = {};
  const next = await context.referralRequisiteSummary(updated);
  assert.doesNotMatch(next,/Новый клуб|клуб 13/);
  assert.match(next,/Реф комиссия итого: 0 ₽/);
  assert.match(next,/-84520 ₽ итого/);
  assert.equal(updated.rows.length,2); // The parent is still a participant.
  assert.equal(updated.rows[0][2], '—');
});

test('Kampashka starts with four editable direct referrals without overriding saved choices', () => {
  const {seedKampashka, directReferrals, updateRule} = require('../lib/club-referrals');
  const state = {clubs:{}};
  const list = () => directReferrals('680649',state,new Map()).map(c=>c.id).sort();
  assert.equal(seedKampashka(state,'first'),true);
  assert.deepEqual(list(),['180213','342648','535731','7777777']);
  updateRule(state,'7777777','',0,'first','second');
  updateRule(state,'342648','680649','0.35','first','second');
  updateRule(state,'535731','180213',1,'first','second');
  assert.equal(seedKampashka(state),false);
  assert.deepEqual(list(),['180213','342648']);
  assert.equal(state.clubs['342648'].referralRules.at(-1).bp,35);
});
