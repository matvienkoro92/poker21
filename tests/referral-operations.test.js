const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../lib/api-handlers/telegram-report-webhook'), 'utf8');

test('Antireg counts internal deals once and keeps referral credits out of the operations export', async () => {
  const ids = ['380971','342895','777','666'];
  const times = [999,1000,1999,2000];
  const state = {clubs:Object.fromEntries(ids.map(id => [id, {referralRules:id === ids[0] ? [] : [{parent:ids[0]}]}]))};
  const names = new Map(ids.map((id,i) => [id,['Кампашка','клуб 13','Новый клуб','ГК покер'][i]]));
  let binding = {type:'club',clubId:ids[0]};
  const context = vm.createContext({
    isAntiregReportChat: id => id === '-1004391487736',
    require: name => name === '../club-team' ? {clubDirectory:()=>names} : require('../lib/club-referrals'),
    clubCredit:require('../lib/club-credit'), clubBindingKey:id=>'binding:'+id, escapeTelegramHtml:String,
    ...require('../lib/club-ledger-account'), PAYMENT_DETAILS_INDEX_KEY: 'index',
    scanRedisKeys: async (pattern, name) => {
      if (name === 'refs.history') return [...times,1000];

      return ids.map(id => pattern.slice(0,-1) + 'club-' + id);
    },
    redisPipeline: async (commands, {context}) => commands.map(([,key], i) => {
      if (context === 'refs.directory') return {result:JSON.stringify(i ? state : binding)};
      if (context === 'refs.commission') assert.equal(key,'poker21:club-referrals:380971:history');
      if (context === 'refs.bindings') return {result:null};
      if (context === 'refs.transfers') return {result:[2000,1000].map(timestamp => JSON.stringify({
        timestamp, comment:'Перенос в основной баланс', operationId:'cabinet:'+timestamp+':'+i,
        rub:{cents:[8650000,-1683000,-866000,-198000,-10000,-20000,-30000][i]},
      }))};
      if (context === 'refs.commission') return {result:times.map(at => JSON.stringify({
        at, child:ids[1], currency:'rub', credit:125,
      }))};
      assert.equal(context,'refs.payments');
      return {result:JSON.stringify({confirmedAt:key, status:'confirmed', id:key, amountCents:15125,
        owner:{chatId:'club-'+ids[key===1999?2:0],name:names.get(ids[0])}, payer:{chatId:'club-'+ids[1]}})};
    }),
  });
  vm.runInContext(source.slice(source.indexOf('async function referralRequisiteSummary'),source.indexOf('async function sendAllPaymentBalances')),context);
  const report = {};
  const text = await context.referralRequisiteSummary('-1004391487736',report);
  assert.match(text,/27470 ₽ итого/);
  assert.match(text,/Всего сделок: 2/);
  assert.match(text,/Реф комиссия итого: 2,5 ₽/);
  assert.deepEqual(Array.from(report.files.find(f=>f.name==="клуб 13").rows, row => Array.from(row).slice(1)), [
    ['1000','клуб 13','Кампашка',151.25], ['1999','клуб 13','Новый клуб',151.25],
  ]);
  assert.match(text,/Новый клуб/);
  const extra = ['964699','577707','535731'];
  ids.push(...extra);
  extra.forEach((id,i) => {
    names.set(id,['Kings KO','Joker Poker','CHICAGO.21'][i]);
    state.clubs[id] = {referralRules:[{parent:i===2?'680649':ids[0]}]};
  });
  const special = {};
  const result = await context.referralRequisiteSummary('-1004391487736',special);
  assert.doesNotMatch(result,/Kings KO|Joker Poker/);
  assert.match(result,/300 ₽ CHICAGO.21/);
  assert.match(result,/27770 ₽ итого/);
  assert.deepEqual(Array.from(special.files,f=>f.name).sort(),['CHICAGO.21','ГК покер','Новый клуб','клуб 13']);
  ids.splice(4);
  for (const id of extra) delete state.clubs[id];
  binding = {type:'union'};
  names.set(ids[0],'BRO.POKER');
  names.set(ids[1],'LudoFriend');
  const bro = {};
  const summary = await context.referralRequisiteSummary('-5039325285',bro);
  assert.doesNotMatch(summary,/BRO.POKER/);
  assert.match(summary,/LudoFriend/);
  assert.equal(bro.files.length,3);
  assert.ok(!bro.files.some(f=>f.name==='BRO.POKER'));
  assert.equal(bro.files.find(f=>f.name==='LudoFriend').rows[0][3],'BRO.POKER');
  assert.equal(bro.files.find(f=>f.name==='Новый клуб').rows.length,1);
  assert.equal(bro.files.find(f=>f.name==='ГК покер').rows.length,0);
  assert.equal(await context.referralRequisiteSummary('-123',{}),null);
  binding = {type:'club',clubId:'777'};
  assert.equal(await context.referralRequisiteSummary('-5039325285',{}),null);
  binding = {type:'club',clubId:ids[0]};
  state.clubs['342895'].referralRules.push({parent:'777'});
  state.clubs['777'].referralRules.push({parent:''});
  const updated = {};
  const next = await context.referralRequisiteSummary('-1004391487736',updated);
  assert.doesNotMatch(next,/Новый клуб|LudoFriend/);
  assert.match(next,/Реф комиссия итого: 0 ₽/);
  assert.match(next,/1980 ₽ итого/);
  assert.equal(updated.files.length,2);
  assert.equal(updated.files[0].rows.length,0);
  assert.match(next,/Всего сделок: 0/);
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

test('Telegram sends the summary and workbook to the requesting group only', async () => {
  const calls = [];
  const context = vm.createContext({
    res:{status:()=>({json:value=>value})},
    isPublicScheduleChat:chat=>chat.public,
    referralRequisiteSummary:async (chat,report)=>{
      if (chat !== '-5039325285') return null;
      report.files = [{name:'LudoFriend'},{name:'TELEGGGKA'}];
      return 'BRO.POKER';
    },
    telegram:async (method,body)=>{calls.push([method,body.chat_id]);return {ok:true};},
    sendReferralOperations:async (chat,msg,file)=>{calls.push(['xlsx',chat,file.name]);return true;},
  });
  const start = source.indexOf('  const chatId = String(message.chat.id);\n  if (/^\\/реквизиты');
  const end = source.indexOf('  if (/^\\/добавить',start);
  assert.ok(start>=0 && end>start);
  vm.runInContext('async function route(message,update){'+source.slice(start,end)+'}',context);
  const msg={text:'/реквизиты рефы',chat:{id:-5039325285,type:'group'}};
  await context.route(msg,{edited_message:msg});
  for(const chat of [{...msg.chat,type:'private'},{...msg.chat,public:true},{...msg.chat,id:-123}]) {
    const message={...msg,chat};
    await context.route(message,{message});
  }
  assert.deepEqual(calls,[]);
  await context.route(msg,{message:msg});
  assert.deepEqual(calls,[['sendMessage','-5039325285'],['xlsx','-5039325285','LudoFriend'],['xlsx','-5039325285','TELEGGGKA']]);
});

test('Excel document and caption identify the referral and transfer period', async () => {
  let form;
  const context = vm.createContext({FormData,Blob,AbortSignal,BOT_TOKEN:'test',
    require:()=>require('../lib/table-xlsx'),
    fetch:async (_,options)=>{form=options.body; return {json:async()=>({ok:true})};},
  });
  vm.runInContext(source.slice(source.indexOf('async function sendReferralOperations'), source.indexOf('async function sendAllPaymentBalances')),context);
  await context.sendReferralOperations('-1',5,{name:'LudoFriend', dates:'14.12.2026 — 21.12.2026',
    period:'14.12.2026, 03:53:56 — 21.12.2026, 03:17:37 МСК',rows:[['14.12.2026','abc','LudoFriend','BRO.POKER',100]]});
  const file=form.get('document');
  assert.equal(file.name,'LudoFriend — 14.12.2026 — 21.12.2026.xlsx');
  assert.match(form.get('caption'),/^LudoFriend .*\n14\.12\.2026, .*МСК$/);
  assert.ok(file.size>0);
});
