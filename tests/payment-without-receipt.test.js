const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const outbox=require('../lib/financial-outbox');
const source=fs.readFileSync(require.resolve('../lib/api-handlers/telegram-report-webhook'),'utf8');
const handler=source.slice(source.indexOf('  const decision=/^norc:'),source.indexOf('  const confirmation=/^depconfirm:'));
test('receipt request and confirmation are private to current receiving club members',async()=>{
  const clubs={r:{owner:'101',staff:['102']},p:{owner:'201'}};
  const item={id:'abc',status:'awaiting_receipt',paymentReportedAt:'today',payer:{id:'p'},owner:{id:'r',name:'Pokerrates'}};
  const notices=[],settlements=[];
  const payloads=outbox.messages({kind:'without-receipt',clubId:'r',itemId:'abc',payer:'PPC 21',amount:'1 300 ₽'},clubs);
  assert.deepEqual(payloads.map(p=>p.chat_id),['101','102']);
  const [need,confirm]=payloads[0].reply_markup.inline_keyboard[0];
  assert.deepEqual([need.text,confirm.text],['Нужен чек','Подтвердить']);
  const call=(button,user)=>vm.runInNewContext('(async()=>{'+handler+'})()',{
    withdrawalCallback:{data:button.callback_data,from:{id:user},message:{chat:{id:user,type:'private'},text:'Сообщение'}},
    getPaymentDetails:async()=>item,redisPipeline:async()=>[{result:JSON.stringify({clubs})}],
    require:()=>outbox,formatPaymentAmount:()=>'1 300 ₽',savePaymentDetails:async(a,b,c,notice)=>notices.push(notice),
    confirmRegisteredPayment:async deal=>{deal.status='confirmed';settlements.push(deal.id);},
    res:{status:()=>({json:()=>{}})},telegram:async()=>({})
  });
  await call(confirm,201);assert.equal(settlements.length,0);
  await call(need,102);await call(need,101);
  assert.equal(notices.length,1);assert.equal(item.status,'awaiting_receipt');
  assert.deepEqual(outbox.messages(notices[0],clubs).map(p=>p.chat_id),['201']);
  await call(confirm,101);await call(confirm,102);
  assert.deepEqual(settlements,['abc']);
});
