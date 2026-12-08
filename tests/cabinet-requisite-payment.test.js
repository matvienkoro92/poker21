const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const {cabinetAccount}=require('../lib/club-ledger-account');
const source=fs.readFileSync(require.resolve('../lib/api-handlers/telegram-report-webhook'),'utf8');
test('cabinet settles a claim with a receipt, retry or cancellation using the authenticated group',async()=>{
  const binding=id=>({type:'club',clubId:id,club:id});
  let item={id:'test',status:'claimed',owner:{id:'a',chatId:'a'},payer:{id:'b',chatId:'b'},amountCents:100000};
  let notice,file,settlements=0;const reminders=[];
  const ctx={
    cabinetAccount,
    unionDirectory:{clubs:['a','b','c'].map(id=>({id,name:id}))},
    cabinetAccountIds:async ids=>new Map([[ids[0],new Set(ids)]]),
    paymentDetailsKey:id=>id,originalPayment:{get:()=>JSON.stringify(item)},formatPaymentAmount:()=>'1000 ₽',
    notifyPaymentAdmin:async party=>{reminders.push(party.id);return true;},
    telegram:async(method,data)=>{reminders.push(data.chat_id);return {ok:true};},
    module:{exports:{}},scanRedisKeys:async()=>['a','b','c'].map(id=>'poker21:telegram-report:club-chat:'+id),
    isMainReportChat:()=>false,getPaymentDetails:async()=>structuredClone(item),
    require:path=>require(path.replace('..','../lib')),cabinetReceiptKey:id=>id,
    drainFinancialOutbox:async()=>{},
    savePaymentDetails:async(next,_,receipt,event)=>{if(event)notice=event;item=next;if(receipt)file=receipt;},
    confirmRegisteredPayment:async next=>{settlements++;item={...next,status:'confirmed'};},
    redisPipeline:async(cmds,opts)=>opts.context==='cabinet.receipt.exists'?[{result:file?1:0}]:opts.context==='cabinet.payment-reminder'?[{result:1}]:opts.context==='cabinet.receipt.read'?[{result:file}]:cmds.map(c=>({result:JSON.stringify(binding(c[1].slice(-1)))}))
  };
  vm.runInNewContext(source.slice(source.indexOf('module.exports.cabinetRequisites=')),ctx);
  const call=(club,action,extra={})=>ctx.module.exports.cabinetRequisites(club,club==='a'?'111':'222',{action,item:'test',chatId:club,actorUsername:'@manager_'+club,...extra});
  const receipt='data:application/pdf;base64,'+Buffer.from('%PDF-1.4 mock').toString('base64');
  await assert.rejects(call('c','paid',{receipt}));
  await assert.rejects(call('b','paid',{receipt:'invalid'}));
  await call('b','paid',{receipt});assert.equal(item.status,'paid');
  await assert.rejects(call('c','receipt'));assert.equal((await call('a','receipt')).receipt,receipt);
  await assert.rejects(call('c','remind'));await assert.rejects(call('a','remind'));await call('b','remind');assert.deepEqual(reminders,['a']);
  await assert.rejects(call('b','confirm'));await call('a','reject');assert.equal(item.status,'claimed');
  const payloads=require('../lib/financial-outbox').messages(notice,{b:{owner:'222'}});
  assert.deepEqual(payloads.map(p=>p.chat_id),['222']);assert.match(payloads[0].text,/платёж на 1000 ₽ не поступил/);
  await assert.rejects(call('a','reject'));
  await assert.rejects(call('a','recheck'));await assert.rejects(call('c','recheck'));
  await call('b','recheck');assert.equal(item.status,'paid');assert.equal((await call('a','receipt')).receipt,receipt);
  assert.equal(notice.kind,'payment-recheck');assert.equal(notice.clubId,'a');await assert.rejects(call('b','recheck'));
  await call('a','confirm');assert.equal(item.paymentActor.id,'222');assert.equal(item.paymentActor.username,'@manager_b');assert.equal(item.confirmationActor.id,'111');assert.equal(item.confirmationActor.username,'@manager_a');await assert.rejects(call('a','confirm'));
  await assert.rejects(call('b','remind'));assert.equal(settlements,1);
  item={...item,status:'claimed'};await call('b','cancel');assert.equal(item.status,'open');assert.equal(item.payer,undefined);
  item={id:'test',status:'claimed',owner:{id:'a',chatId:'a'},payer:{id:'b',chatId:'b'},amountCents:130000,claimExpiresAt:Date.now()+60000};
  await assert.rejects(call('a','report-paid'));
  await assert.rejects(call('c','report-paid'));
  await call('b','report-paid');
  const reportedAt=item.paymentReportedAt;
  assert.ok(reportedAt);
  assert.equal(item.claimExpiresAt,undefined);
  assert.equal(item.paymentActor.id,'222');
  await call('b','report-paid');
  assert.equal(item.paymentReportedAt,reportedAt);
  await assert.rejects(call('b','cancel'));
  await call('a','reject');
  assert.ok(item.paymentDisputedAt);
  assert.equal(item.status,'awaiting_receipt');
  const pending=structuredClone(item);
  await call('a','confirm');
  await assert.rejects(call('a','confirm'));
  item=pending;
  await call('b','paid',{receipt});
  assert.equal(item.paymentReportedAt,reportedAt);
  assert.equal(item.status,'paid');
  await call('a','confirm');

});


test('cabinet gives the phone to the booking club and hides it when the offer reopens',async()=>{
  const phone='+79990000000';
  const details=phone+'\nTest bank\nTest recipient';
  const owner={id:'758417',chatId:'a',name:'Owner'};
  const payer={id:'2',chatId:'b',name:'Payer'};
  let item={id:'test',status:'open',owner,details,amountCents:100000};
  let paused=true;
  const ctx={
    cabinetAccount,
    unionDirectory:{clubs:['a','b','c'].map(id=>({id,name:id}))},
    cabinetAccountIds:async ids=>new Map([[ids[0],new Set(ids)]]),
    listPaymentDetails:async()=>[item],
    paymentDetailsStatusText:()=>'',placementAvailability:async()=>null,
    redisPipeline:async cmds=>cmds.map(()=>({result:[0,0]})),
    require:()=>()=>paused,module:{exports:{}}
  };
  const visible=source.slice(source.indexOf('function visiblePaymentDetails('),source.indexOf('async function allRequisiteItems('));
  vm.runInNewContext(visible+source.slice(source.indexOf('module.exports.cabinetRequisites=')),ctx);
  const list=async club=>(await ctx.module.exports.cabinetRequisites(club,'1',{action:'list',chatId:club})).items;
  const [pausedOffer]=await list('b');
  assert.equal(pausedOffer.bookingPaused,true);
  assert.equal(pausedOffer.number,undefined);
  assert.equal(pausedOffer.details,undefined);
  assert.equal(pausedOffer.bank,'Test bank');
  assert.equal((await list('a'))[0].number,phone);
  paused=false;
  assert.equal((await list('b'))[0].number,undefined);
  item={...item,status:'claimed',payer};
  const [booked]=await list('b');
  assert.equal(booked.number,phone);
  assert.equal(booked.details,details);
  assert.equal((await list('c')).length,0);
  item={...item,status:'open',payer:undefined};
  assert.equal((await list('b'))[0].number,undefined);
});


test('legacy standalone requisites remain manageable from the one club account',async()=>{
  const clubId='22705583094171',old='club-'+clubId,chat='-5130145400';
  const record={id:'legacy',status:'open',amountCents:15000,details:'+79990000000\nБанк',
    owner:{id:clubId,chatId:old,name:'Пентакле'}};
  let removedFrom;
  const ctx={cabinetAccount,module:{exports:{}},unionDirectory:{clubs:[{id:clubId,name:'Пентакле'}]},
    cabinetAccountIds:async()=>new Map([[clubId,new Set([chat])]]),listPaymentDetails:async()=>[record],
    redisPipeline:async()=>[{result:[]}],getPaymentDetails:async()=>record,placementAvailability:async()=>null,paymentDetailsStatusText:()=>'',
    removeOpenPayment:async(_,account)=>{removedFrom=account;return true;}
  };
  const visible=source.slice(source.indexOf('function visiblePaymentDetails('),source.indexOf('async function allRequisiteItems('));
  vm.runInNewContext(visible+source.slice(source.indexOf('module.exports.cabinetRequisites=')),ctx);
  const cabinet=ctx.module.exports.cabinetRequisites;
  const result=await cabinet(clubId,'1',{action:'list',chatId:old});
  assert.equal(result.chatId,chat);
  assert.equal(result.groups.length,1);
  assert.equal(result.items[0].mine,true);
  assert.equal(result.items[0].number,'+79990000000');
  await cabinet(clubId,'1',{action:'remove',item:'legacy',chatId:chat});
  assert.equal(removedFrom,old);
});

test('taking and publishing use the only account for unified and ordinary clubs',async()=>{
  const {unifiedClubAccounts}=require('../lib/club-ledger-account');
  const accounts=new Map([...unifiedClubAccounts,['123','club-123'],['456','-777']]);
  for(const [clubId,account] of accounts){
    const taken=[],published=[];
    const ctx={cabinetAccount,module:{exports:{}},require,
      unionDirectory:{clubs:[{id:clubId,name:'Test club'}]},
      cabinetAccountIds:async()=>new Map([[clubId,new Set([account])]]),
      redisPipeline:async cmds=>cmds.map(()=>({result:1})),
      getPaymentDetails:async()=>({owner:{type:'club',id:'2'}}),
      takeRegisteredPayment:async(_,binding,chat)=>{taken.push([binding.clubId,chat]);return true;},
      paymentEntity:binding=>({id:binding.clubId,type:'club'}),
      parsePaymentDetailsCommand:()=>({action:'publish',amountCents:10000,currency:'rub',details:'Test details'}),
      savePaymentWithinLimit:async item=>{published.push(item.owner.chatId);return {saved:true};},
      markRequisitesChanged(){},broadcastPaymentDetailsNotification:async()=>{},
    };
    vm.runInNewContext(source.slice(source.indexOf('module.exports.cabinetRequisites=')),ctx);
    const cabinet=ctx.module.exports.cabinetRequisites;
    await cabinet(clubId,'1',{action:'take',item:'offer'});
    await cabinet(clubId,'1',{action:'place',amount:'100',phone:'+79990000000',bank:'Bank',recipient:'Test',requestId:'c8078c49-9e53-46bb-8f98-68d69be87329'});
    assert.deepEqual(taken,[[clubId,account]]);
    assert.deepEqual(published,[account]);
  }
});

test('only the publishing user can lock, edit and release an open offer',async()=>{
  const token='00000000-0000-4000-8000-000000000001';
  let stored={id:'offer',createdBy:'alice',owner:{chatId:'a'},status:'open',amountCents:100000,details:'+79990000000\nBank\nRecipient'};
  const originalPayment=new WeakMap();
  const ctx={module:{exports:{}},cabinetAccount,originalPayment,PAYMENT_DETAILS_INDEX_KEY:'test-index',
    unionDirectory:{clubs:[{id:'a',name:'Club'}]},cabinetAccountIds:async()=>new Map([['a',new Set(['a'])]]),
    paymentDetailsKey:id=>id,markRequisitesChanged:()=>{},
    getPaymentDetails:async()=>{const item=structuredClone(stored);originalPayment.set(item,JSON.stringify(stored));return item;},
    redisPipeline:async([[,script,keyCount,key,draftsKey,indexKey,before,after]])=>{
      assert.equal(key,'offer');assert.equal(before,JSON.stringify(stored));stored=JSON.parse(after);return [{result:1}];
    },
    savePaymentWithinLimit:async(item,before)=>{assert.equal(before,JSON.stringify(stored));stored=item;return {saved:true};},
  };
  const slice=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end));
  vm.runInNewContext(slice('function parsePaymentDetailsCommand(','function parsePaymentDetailsMessage(')+
    slice('function visiblePaymentDetails(','async function allRequisiteItems(')+source.slice(source.indexOf('module.exports.cabinetRequisites=')),ctx);
  const action=(action,user='alice',extra={})=>ctx.module.exports.cabinetRequisites('a',user,{action,item:'offer',chatId:'a',editToken:token,...extra});
  const visible=()=>ctx.visiblePaymentDetails([stored],'b').length;
  await assert.rejects(action('edit-start','bob'),{status:403});
  await action('edit-start');assert.equal(visible(),0);
  await assert.rejects(action('edit-start','alice',{editToken:token.replace(/1$/,'2')}),{status:409});
  await action('edit-renew');await action('edit-cancel');assert.equal(visible(),1);
  await action('edit-start');stored.editLease.until=Date.now()-1;assert.equal(visible(),1);
  await assert.rejects(action('edit-save'),{status:409});
  await action('edit-start');await action('edit-save','alice',{amount:'2000',phone:'+79990000001',bank:'Other bank',recipient:'New recipient',comment:'Updated'});
  assert.equal(visible(),1);assert.equal(stored.amountCents,200000);assert.match(stored.details,/Other bank/);
  await action('edit-start','alice',{keepDraft:true});stored.editLease.until=1;
  assert.equal(visible(),0);
  const fields={method:'phone',phone:'123',card:'',recipient:'',amount:'',splitMinimum:'',comment:'Черновик',bank:''};
  await action('edit-draft','alice',{fields});
  const newToken=token.replace(/1$/,'2');
  const resumed=await action('edit-resume','alice',{newToken});
  assert.equal(resumed.fields.comment,'Черновик');
  await assert.rejects(action('edit-draft','alice',{fields}),{status:409});
  await assert.rejects(action('edit-cancel','bob',{editToken:newToken}),{status:403});
  await action('edit-cancel','alice',{editToken:newToken});
  assert.equal(stored.amountCents,200000);assert.equal(visible(),1);
  stored.status='claimed';await assert.rejects(action('edit-start'),{status:409});
});

test('amount search matches exact single payments and available split amounts',()=>{
  const client=fs.readFileSync(require.resolve('../club-team.js'),'utf8');
  const matches=vm.runInNewContext(client.slice(client.indexOf('function matchesBookingAmount('),client.indexOf('function chooseBookingAmount('))+'matchesBookingAmount');
  const offer={amount:20000};
  assert.ok(matches(offer,2000000));
  assert.equal(matches(offer,1200000),false);
  const split={...offer,minimumCents:1000000,availableCents:1500000};
  for(const amount of [1000000,1200000,1500000])assert.ok(matches(split,amount));
  for(const amount of [0,999999,1500001])assert.equal(matches(split,amount),false);
  for(const flag of ['mine','taker','historyOnly','bookingPaused'])assert.equal(matches({...split,[flag]:true},1200000),false);
});
