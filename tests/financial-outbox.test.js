const test = require('node:test');
const assert = require('node:assert/strict');
const { drain, PREFIX, DUE } = require('../lib/financial-outbox');

function fixture() {
  const values = new Map([[PREFIX + 'test', JSON.stringify({ kind: 'merge', id: 'one', transfers: [
    { chatId: 'a', amount: -100, before: 300, after: 200 },
    { chatId: 'b', amount: 90, before: 0, after: 90 },
  ] })]]);
  const due = new Map([['test', 0]]);
  const redis = async commands => commands.map(([cmd, key, ...args]) => {
    let result;
    if (cmd === 'ZRANGEBYSCORE') result = [...due].filter(([, time]) => time <= Number(args[1])).map(([id]) => id);
    else if (cmd === 'ZSCAN') result = ['0', [...due].flatMap(([id, time]) => [id, String(time)])];
    else if (cmd === 'GET') result = values.get(key) || null;
    else if (cmd === 'SET') {
      result = args.includes('NX') && values.has(key) ? null : 'OK';
      if (result) values.set(key, args[0]);
    } else if (cmd === 'INCR') { result = Number(values.get(key) || 0) + 1; values.set(key, result); }
    else if (cmd === 'ZADD') { due.set(args[1], Number(args[0])); result = 1; }
    else if (cmd === 'ZREM') { due.delete(args[0]); result = 1; }
    else if (cmd === 'EVAL') { if (values.get(args[1]) === args[2]) values.delete(args[1]); result = 1; }
    else throw new Error(cmd);
    return { result };
  });
  return { redis, values, due };
}

test('retry sends only undelivered recipient and preserves event after failure', async () => {
  const f = fixture();
  const sent = [];
  let clock = 100;
  await drain({ redis: f.redis, now: () => clock, send: async body => {
    sent.push(body.chat_id);
    return body.chat_id === 'a' ? { ok: true, result: { message_id: 1 } } : { ok: false, error_code: 429, parameters: { retry_after: 120 } };
  } });
  assert.deepEqual(sent, ['a', 'b']);
  assert.ok(f.due.get('test') >= 120100);
  clock = 200000;
  await drain({ redis: f.redis, now: () => clock, send: async body => { sent.push(body.chat_id); return { ok: true, result: { message_id: 2 } }; } });
  assert.deepEqual(sent, ['a', 'b', 'b']);
  assert.equal(f.due.size, 0);
  await drain({ redis: f.redis, now: () => clock, send: async () => assert.fail('duplicate') });
  assert.ok(f.values.has(PREFIX + 'test'));
});

test('concurrent workers share lease and cannot send the same event twice', async () => {
  const f = fixture();
  const sent = [];
  const options = { redis: f.redis, now: () => 100, send: async body => { sent.push(body.chat_id); return { ok: true, result: { message_id: sent.length } }; } };
  await Promise.all([drain(options), drain(options)]);
  assert.deepEqual(sent, ['a', 'b']);
});

test('network failure remains queued, never becomes delivered', async () => {
  const f = fixture();
  await drain({ redis: f.redis, now: () => 100, send: async () => { throw new Error('timeout'); } });
  assert.equal(f.values.has(PREFIX + 'test:delivered'), false);
  assert.equal(f.due.size, 1);
});

 test('queued activity summary is cancelled while financial events still deliver', async () => {
  const f = fixture();
  const id = 'weekly:group:2026-08-24';
  f.values.set(PREFIX + id, JSON.stringify({ kind: 'summary', payload: { chat_id: 'group', text: 'activity' } }));
  f.due.set(id, 0);
  const sent = [];
  await drain({ redis: f.redis, now: () => 100, send: async body => {
    sent.push(body.chat_id); return { ok: true, result: { message_id: sent.length } };
  } });
  assert.deepEqual(sent, ['a', 'b']);
  assert.equal(f.due.size, 0);
  assert.equal(f.values.get(PREFIX + id + ':cancelled'), '100');
  assert.equal(f.values.has(PREFIX + id + ':delivered'), false);
  assert.ok(f.values.has(PREFIX + id));
});

test('club message goes to the peer admin and its Telegram reply maps to the reservation', async () => {
  const f = fixture();
  const route = {item:'deal-a', clubId:'club-b', chatId:'-200', peer:'-100', session:'booking-a'};
  f.values.set(PREFIX+'test',JSON.stringify({kind:'club-dialog',route,item:route.item,
    message:{club:'Альфа',author:'@ivan',text:'Уточните сумму'}}));
  f.values.set('poker21:club-cabinet:access:v1',JSON.stringify({clubs:{'club-b':{owner:'123'}}}));
  const sent=[];
  await drain({redis:f.redis,now:()=>100,send:async body=>{
    sent.push(body);return {ok:true,result:{message_id:42}};
  }});
  assert.deepEqual(sent.map(x=>x.chat_id),['123']);
  assert.match(sent[0].text,/Альфа · @ivan/);
  assert.equal(sent[0].reply_markup.force_reply,true);
  assert.deepEqual(JSON.parse(f.values.get('poker21:dialog-reply:123:42')),route);
});

test('confirmed withdrawal updates the original paid notification for each recipient',async()=>{
  for(const hasReceipt of [true,false]){
    const f=fixture(),sent=[];
    const paid={kind:'withdrawal-paid',reservationId:'r',club:'ALL FRIENDS PLUS',contactId:'1234',details:'Банк: тест',amountCents:3500000,hasReceipt};
    const daily={kind:'withdrawal-daily',confirmedAt:Date.now(),rows:[{payer:paid.club,amount:paid.amountCents}]};
    const send=async body=>{sent.push(body);return {ok:true,result:{message_id:sent.length}}};
    for(const event of [paid,daily]){
      const id=event.kind+':r';
      f.values.set(PREFIX+id,JSON.stringify(event));
      await drain({redis:f.redis,send,eventId:id});
    }
    const edits=sent.filter(x=>x.message_id);
    assert.equal(edits.length,2);
    for(const edit of edits){
      assert.equal(sent[edit.message_id-1].chat_id,edit.chat_id);
      assert.match(edit[hasReceipt?'caption':'text'],/ALL FRIENDS PLUS[\s\S]*35[\s\u00a0]000[\s\S]*Сделка завершена/);
      assert.match(edit[hasReceipt?'caption':'text'],/Банк: тест/);
      assert.equal(edit.reply_markup.inline_keyboard.at(-1)[0].url,'tg://user?id=1234');
      assert.ok(edit.reply_markup.inline_keyboard.flat().every(button=>!button.callback_data));
    }
  }
});

test('confirmation edits the sender receipt caption even when confirmation arrived first',async()=>{
  const f=fixture(),id='sender-receipt:booking:date';
  f.values.set(PREFIX+id,JSON.stringify({kind:'sender-receipt',sender:'123',owner:'Nuts_and_Bluff',amount:'15 000 ₽',cabinetReceipt:'booking:sender:date',confirmation:'deal:booking'}));
  f.values.set(PREFIX+'deal:booking',JSON.stringify({item:{id:'booking',paidAt:'date'}}));
  const bodies=[];
  const send=async body=>{bodies.push(body);return {ok:true,result:{message_id:42}};};
  await drain({redis:f.redis,eventId:id,send});
  assert.equal(bodies[0].chat_id,'123');
  assert.equal(bodies[1].message_id,42);
  assert.equal(bodies[1].chat_id,'123');
  assert.equal(bodies[1].caption,'✅ Оплата подтверждена клубом «Nuts_and_Bluff» · 15 000 ₽');
  await drain({redis:f.redis,eventId:id,send});
  assert.equal(bodies.length,2);
});

test('cabinet receipt reaches receiving club members once with a link to the booking',async()=>{
  const f=fixture();
  const event={kind:'receiver-receipt',itemId:'abc123',paidAt:'now',clubId:'a',payer:'Тест',amount:'6 000 ₽',cabinetReceipt:'file'};
  f.values.set(PREFIX+'test',JSON.stringify(event));
  f.values.set('poker21:telegram-report:payment-details:abc123',JSON.stringify({status:'paid',paidAt:'now'}));
  f.values.set('poker21:club-cabinet:access:v1',JSON.stringify({clubs:{a:{owner:'11',staff:['11','22']},b:{owner:'33'}}}));
  const sent=[];
  const opts={redis:f.redis,eventId:'test',send:async body=>{sent.push(body);return {ok:true,result:{message_id:7}}}};
  await drain(opts);await drain(opts);
  assert.deepEqual(sent.map(b=>b.chat_id),['11','22']);
  assert.equal(sent[0].cabinetReceipt,'file');
  assert.match(sent[0].reply_markup.inline_keyboard[0][0].url,/startapp=deal_abc123/);
});

test('cancellation edits the original private booking messages with the correct deal link',async()=>{
  const f=fixture();f.due.clear();
  const event={reservationId:'test-booking',club:'Первый клуб',clubId:'123',amountCents:1000000};
  const sent=[];
  for(const kind of ['withdrawal-claim','withdrawal-cancelled']){
    const id=kind+':'+event.reservationId;
    f.values.set(PREFIX+id,JSON.stringify({...event,kind}));f.due.set(id,0);
    await drain({redis:f.redis,now:()=>100,send:async body=>{
      sent.push(body);return {ok:true,result:{message_id:body.message_id||sent.length}};
    }});
  }
  assert.equal(sent.length,4);
  for(const [index,edit] of sent.slice(2).entries()){
    assert.equal(edit.chat_id,sent[index].chat_id);assert.equal(edit.message_id,index+1);
    assert.match(edit.text,/Бронь отменена/);
    assert.match(edit.reply_markup.inline_keyboard[0][0].url,/deal_w_owner-test-booking/);
  }
});

test('extension and expiry update the original booking with the same Moscow deadline',async()=>{
  const f=fixture();f.due.clear();
  const sent=[],initial=Date.UTC(2026,10,27,18,5);
  for(const [kind,expiresAt] of [['withdrawal-claim',initial],['withdrawal-extended',initial+3600000],['withdrawal-expired',initial+3600000]]){
    const id=kind+':r1';
    f.values.set(PREFIX+id,JSON.stringify({kind,expiresAt,reservationId:'r1',club:'Клуб',clubId:'123',amountCents:320000}));
    f.due.set(id,0);
    await drain({redis:f.redis,now:()=>100,send:async body=>{
      sent.push(body);return {ok:true,result:{message_id:body.message_id||sent.length}};
    }});
  }
  assert.equal(sent.length,6);
  assert.match(sent[0].text,/21:05 МСК/);
  assert.match(sent[2].text,/Бронь продлена.*22:05 МСК/);
  assert.match(sent[4].text,/Срок брони истёк в 22:05 МСК/);
  assert.equal(sent[2].message_id,1);assert.equal(sent[4].message_id,1);
});


test('minute recovery completes due cabinet transfers and skips acknowledged reports', async () => {
  const f = fixture(); f.due.clear();
  const id = 'merge:cabinet:completed-transfer';
  const key = PREFIX + id;
  const transfers = Array.from({length:14}, (_, index) => ({
    clubId: String(index + 1), clubName: 'Клуб ' + (index + 1), currency: 'rub',
    amount: 100, before: 0, after: 100,
  }));
  const clubs = Object.fromEntries(transfers.map(({clubId}) => [clubId, {owner: String(100 + Number(clubId))}]));
  f.values.set('poker21:club-cabinet:access:v1', JSON.stringify({clubs}));
  f.values.set(key, JSON.stringify({kind:'club-balance-merge', id, transfers}));
  f.due.set(id, 0);
  for (const {clubId} of transfers.slice(0, 4)) {
    f.values.set(key + ':club:' + clubId + ':recipient:' + clubs[clubId].owner, 'sent');
  }
  f.due.set('merge:cabinet:future', 60000);
  const sent = [];
  const options = {redis:f.redis, now:()=>100, minuteRecovery:true, send:async message=>{
    sent.push(message.chat_id);
    return {ok:true, result:{message_id:sent.length}};
  }};
  assert.deepEqual(await drain(options), {delivered:10});
  assert.deepEqual(sent, transfers.slice(4).map(({clubId})=>clubs[clubId].owner));
  assert.equal(f.values.get(key + ':delivered'), '100');
  assert.deepEqual(await drain(options), {delivered:0});
  assert.equal(sent.length, 10);
  assert.deepEqual([...f.due.keys()], ['merge:cabinet:future']);
});

test('club deal updates deliver each original receipt privately to both platform owners once',async()=>{
  const {serialize,ownerIds}=require('../lib/club-deal-owner-updates');
  const previous={id:'booking',status:'claimed',payer:{name:'Плательщик'},owner:{name:'Получатель'}};
  const item={...previous,status:'paid'};
  for(const source of [{cabinetReceipt:'saved-file'},{fromChat:'-100123',fromMessage:91}]){
    const event=JSON.parse(serialize(previous,item,{kind:'sender-receipt',sender:'123',...source},'17 000 ₽'));
    const f=fixture(),sent=[];
    f.values.set(PREFIX+event.id,JSON.stringify(event));
    const opts={redis:f.redis,eventId:event.id,send:async body=>{sent.push(body);return {ok:true,result:{message_id:17}};}};
    await drain(opts);await drain(opts);
    assert.deepEqual(sent.map(body=>body.chat_id),ownerIds);
    for(const body of sent){
      assert.match(body.text,/Плательщик → Получатель/);
      if(source.cabinetReceipt)assert.equal(body.cabinetReceipt,source.cabinetReceipt);
      else assert.deepEqual([body.from_chat_id,body.message_id,body.copyReceipt],['-100123',91,true]);
    }
  }
  assert.equal(serialize(item,item,null,'17 000 ₽'),'');
});

test('confirmed transfer shows each group its own recorded balance change',()=>{
  const {messages}=require('../lib/financial-outbox');
  const event={kind:'deal',ownerAfter:-8000,payerAfter:3100,item:{
    currency:'usd',amountCents:3000,owner:{name:'A',chatId:'-1'},payer:{name:'B',chatId:'-2'},
    balanceOperation:{feeCents:100,ownerDeltaCents:-3000,payerDeltaCents:2900}
  }};
  assert.ok(messages(event).every(row=>!String(row.chat_id).startsWith('-')));
  event.groupChats={payer:'-2',owner:'-1'};
  const rows=messages(event);
  const incoming=rows.find(row=>row.chat_id==='-1');
  assert.equal(incoming.parse_mode,'HTML');
  assert.deepEqual(incoming.reply_markup.inline_keyboard,[[{text:'Операции этой недели',callback_data:'balmenu:payment:current-week'}]]);
  assert.equal(incoming.text,'🟢 Входящий перевод подтверждён\n💸 <b>30 $</b>\n🏷️ B → A\n\n⚖️ было <b>−50 $</b> → стало <b>−80 $</b>');
  assert.match(rows.find(row=>row.chat_id==='-2').text,/^🔴 Исходящий перевод[\s\S]*было <b>2 \$<\/b> → стало <b>31 \$<\/b>/);
});

test('retry of a confirmed deal only retries the outstanding group delivery',async()=>{
  const f=fixture(), id='deal:retry', sent=[];
  const item={amountCents:100,owner:{id:'a',name:'A'},payer:{id:'b',name:'B'},
    balanceOperation:{feeCents:0,ownerDeltaCents:-100,payerDeltaCents:100}};
  f.values.set(PREFIX+id,JSON.stringify({kind:'deal',item,groupChats:{owner:'-1',payer:'-2'},ownerAfter:0,payerAfter:100}));
  f.values.set('poker21:club-cabinet:access:v1',JSON.stringify({clubs:{a:{owner:'11'},b:{owner:'22'}}}));
  const options={redis:f.redis,eventId:id,send:async body=>{
    sent.push(body.chat_id);
    if(body.chat_id==='-1'&&sent.filter(chat=>chat==='-1').length===1)return {ok:false,error_code:429};
    return {ok:true,result:{message_id:9}};
  }};
  await drain(options);await drain(options);await drain(options);
  assert.deepEqual(sent.filter(chat=>chat.startsWith('-')),['-2','-1','-1']);
});

test('confirmation bypasses the backlog and minute recovery retries only the missing owner',async()=>{
  const f=fixture(), id='withdrawal-daily:recent', sent=[];
  f.due.clear();
  for(let i=0;i<12;i++)f.due.set('older:'+i,0);
  f.values.set(PREFIX+id,JSON.stringify({kind:'withdrawal-daily',confirmedAt:100,rows:[]}));
  f.due.set(id,100);
  let clock=100;
  const options={redis:f.redis,now:()=>clock,send:async body=>{
    sent.push(body.chat_id);
    if(clock===100&&body.chat_id==='5053253480')return {ok:false,error_code:429};
    return {ok:true,result:{message_id:9}};
  }};
  await drain({...options,eventId:id});
  assert.deepEqual(sent,['388008256','5053253480']);
  clock=120100;
  await drain({...options,minuteRecovery:true});
  assert.deepEqual(sent,['388008256','5053253480','5053253480']);
  assert.ok(f.values.has(PREFIX+id+':delivered'));
});

test('new cabinet merges notify only the affected club groups once, including on retry',async()=>{
  const f=fixture(), id='merge:cabinet:groups', key=PREFIX+id;
  const transfer={clubId:'a',clubName:'Alpha',groupIds:['-101','-102'],amount:-100,before:200,after:100};
  const event={kind:'club-balance-merge',id,transfers:[transfer,{...transfer,currency:'usd'},
    {...transfer,clubId:'b',clubName:'Beta',groupIds:['-103']}]};
  const clubs={a:{owner:'11'},b:{owner:'22'}};
  const {messages}=require('../lib/financial-outbox');
  assert.deepEqual(messages(event,clubs).map(row=>row.chat_id),['11','22']);
  event.notifyGroups=true;
  f.values.set(key,JSON.stringify(event));
  f.values.set('poker21:club-cabinet:access:v1',JSON.stringify({clubs}));
  const sent=[];
  const options={redis:f.redis,eventId:id,send:async body=>{
    sent.push(body.chat_id);
    if(body.chat_id==='-102'&&sent.filter(chat=>chat==='-102').length===1)return {ok:false,error_code:429};
    if(body.chat_id==='-103')assert.doesNotMatch(body.text,/Alpha/);
    return {ok:true,result:{message_id:7}};
  }};
  await drain(options);await drain(options);
  assert.deepEqual(sent,['11','-101','-102','22','-103','-102']);
});

test('referral credit notifies only the parent club groups in the credited currency',()=>{
  const {messages}=require('../lib/financial-outbox');
  for(const [currency,symbol] of [['rub','₽'],['usd','$']]){
    const rows=messages({kind:'referral-credit',child:'TELEGGGKA',credit:3000,balance:7500,currency,
      groupChats:['-100123','-100123','club-123','123']});
    assert.deepEqual(rows.map(row=>row.chat_id),['-100123']);
    assert.ok(rows[0].text.includes('30,00 '+symbol));
    assert.ok(rows[0].text.includes('Реферальный баланс: было 45,00 '+symbol+' → стало 75,00 '+symbol));
    assert.match(rows[0].text,/TELEGGGKA/);
  }
});

test('minute recovery delivers a queued withdrawal receipt once, despite unrelated backlog',async()=>{
  const f=fixture(),id='withdrawal-paid:booking42';
  f.due.clear();
  for(let n=0;n<40;n++)f.due.set('deal:'+n,0);
  f.values.set(PREFIX+id,JSON.stringify({kind:'withdrawal-paid',reservationId:'booking42',amountCents:600000,hasReceipt:true,club:'Test'}));
  f.due.set(id,0);
  const sent=[];
  const opts={redis:f.redis,minuteRecovery:true,now:()=>100,send:async m=>{
    sent.push(m);
    return {ok:true,result:{message_id:7}};
  }};
  await drain(opts);
  await drain(opts);
  assert.equal(sent.length,2);
  assert.equal(new Set(sent.map(m=>m.chat_id)).size,2);
  assert.ok(sent.every(m=>m.receiptId==='booking42'));
  assert.ok(f.values.has(PREFIX+id+':delivered'));
  assert.equal(f.due.size,0);
});

test('cancelled notifications cannot be replayed by a direct call or a stale queue entry',async()=>{
  const f=fixture(),calls=[];
  f.values.set(PREFIX+'test:cancelled','100');
  const opts={redis:f.redis,send:async m=>calls.push(m)};
  await drain({...opts,eventId:'test'});
  f.due.set('test',0);
  await drain({...opts,minuteRecovery:true});
  assert.equal(calls.length,0);
  assert.equal(f.due.size,0);
  assert.ok(!f.values.has(PREFIX+'test:delivered'));
});

test('minute recovery isolates malformed events and delivers ordinary work behind them',async()=>{
  const f=fixture(), sent=[];
  f.due.clear();
  f.values.set(PREFIX+'bad','{');
  f.due.set('bad',0);
  f.due.set('test',0);
  await drain({redis:f.redis,minuteRecovery:true,now:()=>1,send:async m=>{sent.push(m.chat_id);return {ok:true};}});
  assert.deepEqual(sent,['a','b']);
  assert.ok(f.due.get('bad')>1);
  assert.equal(f.due.size,1);
});

test('permanent failures leave active queue after eight rounds without a false receipt',async()=>{
  const f=fixture();
  let time=100;
  for(let n=0;n<8;n++){
    await drain({redis:f.redis,minuteRecovery:true,now:()=>time,send:async()=>({ok:false,error_code:403})});
    time+=4000000;
  }
  assert.ok(f.values.has(PREFIX+'test:failed'));
  assert.ok(!f.values.has(PREFIX+'test:delivered'));
  assert.ok(f.values.has(PREFIX+'test'));
  assert.equal(f.due.size,0);
});

test('migration redirects only the pending group notice and preserves its delivery marker',async()=>{
  const f=fixture(), id='deal:upgrade', sent=[];
  const item={amountCents:301000,owner:{id:'a',name:'A'},payer:{id:'b',name:'B'},
    balanceOperation:{feeCents:0,ownerDeltaCents:-301000,payerDeltaCents:301000}};
  f.values.set(PREFIX+id,JSON.stringify({kind:'deal',item,groupChats:{owner:'-1',payer:'-2'},ownerAfter:0,payerAfter:301000}));
  f.values.set('poker21:club-cabinet:access:v1',JSON.stringify({clubs:{a:{owner:'11'},b:{owner:'22'}}}));
  const options={redis:f.redis,eventId:id,send:async body=>{
    sent.push(body.chat_id);
    if(body.chat_id==='-1')return {ok:false,error_code:400};
    return {ok:true,result:{message_id:9}};
  }};
  await drain(options);
  sent.length=0;
  const ledger=require('../lib/club-ledger-account');
  await ledger.withCabinetLinks(async()=>[{result:['a','-10099']},{result:['-1','-10099']}],async()=>{
    assert.equal(ledger.ledgerAccount('-1'),'-10099');
    assert.equal(ledger.ledgerAccount('club-a'),'-10099');
    await drain(options);
    await drain(options);
  });
  assert.deepEqual(sent,['-10099']);
  assert.equal(ledger.ledgerAccount('-1'),'-1');
});

test('club transfer shows each club its own balance and both sides to shared viewers',()=>{
  const {messages}=require('../lib/financial-outbox');
  const event={kind:'club-transfer',text:'A & B → <club>',currency:'₽',fromName:'A & B',toName:'<club>',
    recipients:['1','2','3'],groupChats:['-11','-22','-11'],debitViewers:['1','3','-11'],creditViewers:['2','3','-22'],
    beforeDebit:'5000000',afterDebit:'0',beforeCredit:'-10000',afterCredit:'4890000'};
  const rows=messages(event);
  assert.equal(rows.length,5);
  for(const r of rows){
    const text=r.text.replace(/\u00a0/g,' ');
    assert.equal(text.includes('было <b>50 000 ₽</b> → стало <b>0 ₽</b>'),event.debitViewers.includes(r.chat_id));
    assert.equal(text.includes('было <b>-100 ₽</b> → стало <b>48 900 ₽</b>'),event.creditViewers.includes(r.chat_id));
    assert.ok(text.includes('A &amp; B → &lt;club&gt;'));
  }
  assert.match(messages({...event,currency:'$',afterDebit:'123'})[0].text,/1,23 \$/);
  assert.deepEqual(messages({kind:'club-transfer',text:'old',recipients:['1']}),[{chat_id:'1',text:'old'}]);
});
