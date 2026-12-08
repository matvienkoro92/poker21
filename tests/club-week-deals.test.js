const test=require('node:test'),assert=require('node:assert/strict');
const {messages}=require('../lib/club-week-deals');
const now=Date.parse('2026-11-30T03:00:00Z');
function deal(id,at){return {id,status:'confirmed',payer:{name:'A'},owner:{name:'B'},confirmedAt:at,currency:'usd',amountCents:10000};}
test('Sunday ends at 06:00 Moscow on Monday, split pages keep the day and credits count once',()=>{
  const first='2026-11-23T03:00:00Z',last='2026-11-30T02:59:59Z';
  const items=Array.from({length:14},(_,i)=>deal(String(i),first));
  items.push(deal('new',new Date(now).toISOString()),deal('old','2026-11-23T02:59:59Z'),{...deal('void',first),status:'voided'},deal('deposit-abc',last));
  const credits=[{id:'abc',clubId:'42',confirmedAt:Date.parse(last),amountCents:300000}];
  const clubs=new Map();
  const [week]=messages(items,credits,clubs,now,true);
  assert.match(week.text,/23\.11\.2026 · понедельник · 14\n1\. 06:00 · A → B/);
  assert.match(week.text,/29\.11\.2026 · воскресенье · 1\n1\. 05:59 · 42 → Два туза/);
  assert.match(week.text,/Сделок за неделю: 15/);
  const boldTotals=week.entities.map(({type,offset,length})=>{
    assert.equal(type,'bold');
    return week.text.slice(offset,offset+length);
  });
  assert.equal(boldTotals.length,3);
  assert.match(boldTotals[2],/^Итого: /);
  assert.match(boldTotals[0],/^Итого за день: 1\s400,00 \$$/);
  assert.match(boldTotals[1],/^Итого за день: 3\s000,00 ₽$/);
  assert.match(week.text,/1\s400,00 \$ \+ 3\s000,00 ₽/);
  assert.equal(week.reply_markup.inline_keyboard.length,8);
  const monday=week.reply_markup.inline_keyboard[1][0];
  assert.equal(monday.text,'Сделки понедельник');
  const start=Number(monday.callback_data.split(':')[1]);
  const [firstPage]=messages(items,credits,clubs,now,false,{start,day:0,page:0});
  assert.equal(firstPage.reply_markup.inline_keyboard.flat().filter(button=>button.url).length,12);
  const [secondPage]=messages(items,credits,clubs,now,false,{start,day:0,page:1});
  assert.match(secondPage.text,/13\. 06:00/);
  assert.match(secondPage.text,/14\. 06:00/);
  assert.doesNotMatch(secondPage.text,/05:59/);
  assert.equal(secondPage.reply_markup.inline_keyboard.at(-1)[0].callback_data,'weekdeals:'+start+':week');
  const [sunday]=messages(items,credits,clubs,now,false,{start,day:6,page:0});
  assert.match(sunday.text,/воскресенье · 29.11.2026/);
  assert.match(sunday.text,/1\. 05:59/);
  const [current]=messages(items,credits,clubs,now,false);
  assert.match(current.text,/30.11.2026 — 06.12.2026/);
  assert.match(current.text,/Сделок за неделю: 1/);
  assert.deepEqual(messages(items,credits,clubs,now,false,{start:start+1,day:0,page:0}),[]);
});
test('empty day opens from the week menu and can return',()=>{
  const [week]=messages([],[],new Map(),now,true);
  const start=Number(week.reply_markup.inline_keyboard[1][0].callback_data.split(':')[1]);
  const [day]=messages([],[],new Map(),now,false,{start,day:1,page:0});
  assert.match(day.text,/вторник · 24.11.2026/);
  assert.match(day.text,/Сделок нет/);
  assert.equal(day.entities,undefined);
  assert.equal(day.reply_markup.inline_keyboard.length,1);
});

test('week over Telegram text limit keeps daily totals and day buttons',()=>{
  const items=Array.from({length:200},(_,i)=>deal(String(i),'2026-11-23T03:00:00Z'));
  const [week]=messages(items,[],new Map(),now,true);
  assert.ok(week.text.length<=4096);
  assert.match(week.text,/понедельник · 200\nИтого за день: 20\s000,00 \$/);
  assert.match(week.text,/Полный список сделок доступен по кнопкам дней/);
  assert.equal(week.reply_markup.inline_keyboard.length,8);
});

test('cabinet and bot count the same operating week and subtract only deals taken by Два Туза',()=>{
  const {confirmedDeals}=require('../lib/club-week-deals');
  const {weeklyReport}=require('../lib/club-requisite-weeks');
  const monday='2026-11-30T03:00:00Z';
  const regular=(id,at,payerId,ownerId)=>({
    ...deal(id,at),currency:'rub',payer:{name:'Плательщик',id:payerId},owner:{name:'Получатель',id:ownerId},
  });
  const items=[
    regular('previous','2026-11-30T02:59:59Z','758417','9'),
    regular('taken',monday,'758417','9'),
    regular('received',monday,'9','758417'),
    regular('deposit-credit',monday,'9','758417'),
  ];
  const credits=[{id:'credit',clubId:'9',confirmedAt:Date.parse(monday),amountCents:20000}];
  const clubs=new Map();
  const [current,previous]=weeklyReport(items,'2026-11-30',undefined,confirmedDeals(items,credits,clubs));
  assert.deepEqual(current.dealTotals.rub,{gross:40000,taken:10000,net:30000});
  assert.equal(current.rows.length,3);
  assert.equal(previous.rows[0].id,'previous');
  const [week]=messages(items,credits,clubs,Date.parse(monday),false);
  assert.match(week.text,/Сделок за неделю: 3\nОборот: 400,00 ₽\nВзял клуб «Два Туза»: −100,00 ₽\nИтого: 300,00 ₽/);
});

test('club view groups both directions, lists each operation once and paginates',()=>{
  const start=Date.parse('2026-11-23T03:00:00Z');
  const at=new Date(start+60000).toISOString();
  const direct=deal('one',at);
  const reverse={...deal('two',at),payer:direct.owner,owner:direct.payer};
  const other={...deal('three',at),payer:{name:'C'},owner:{name:'D'}};
  const rows=[other,direct,reverse,...Array.from({length:11},(_,i)=>deal('more'+i,at))];
  const [weekly]=messages(rows,[],new Map(),now,true);
  assert.equal(weekly.reply_markup.inline_keyboard[0][0].text,'По клубам');
  assert.equal(weekly.reply_markup.inline_keyboard[0][0].callback_data,'weekdeals:'+start+':clubs:0');
  const [first]=messages(rows,[],new Map(),now,false,{start,view:'clubs',page:0});
  const [second]=messages(rows,[],new Map(),now,false,{start,view:'clubs',page:1});
  assert.match(first.text,/A ↔ B · операций: 13/);
  assert.match(second.text,/A ↔ B · операций: 13[\s\S]*C ↔ D · операций: 1/);
  const links=[first,second].flatMap(view=>view.reply_markup.inline_keyboard.flat().filter(button=>button.url));
  assert.equal(links.length,14);
  assert.equal(new Set(links.map(button=>button.url)).size,14);
  assert.match(first.text+second.text,/B → A/);
  assert.equal(second.reply_markup.inline_keyboard.at(-1)[0].callback_data,'weekdeals:'+start+':week');
});

test('a reversed posted reservation stays out of reports when the source still lists its payment',()=>{
  const {confirmedDeals}=require('../lib/club-week-deals');
  const credit={id:'abc',clubId:'42',amountCents:600000,confirmedAt:now,takingFeeBps:200};
  const posted={...deal('deposit-abc',new Date(now).toISOString()),reservationId:'abc',status:'voided'};
  assert.deepEqual(confirmedDeals([posted],[credit],new Map()),[]);
});
