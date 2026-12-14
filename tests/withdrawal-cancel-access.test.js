const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync(require.resolve('../club-team.js'),'utf8');
function block(start,end){
  const i=source.indexOf(start),j=source.indexOf(end,i);
  assert.ok(i>=0&&j>i);
  return source.slice(i,j);
}
for(const admin of [false,true])test('pending withdrawal controls and receipt status, admin='+admin,()=>{
  const labels=[],hint={toggleAttribute(){}};
  const row={append:(...args)=>labels.push(...args),querySelector:q=>q==='[data-receipt-feedback]'?hint:null};
  const x={taker:true,id:'withdrawal:test',amount:3000,cancelPaidAt:123,status:'Ожидает подтверждения'};
  const context=vm.createContext({x,row,registry:{canDeleteRequisites:admin},button:label=>label,
    receiptFeedback:new Map([[x.id,{sent:true,text:'Чек отправлен'}]]),rubles:()=> '3 000 ₽',bookingDeadline:()=>''});
  vm.runInContext(block('const cancelPaidButton=', 'const selected=registry.selectedBooking')+
    block('if(registry.canDeleteRequisites&&x.cancelPaidAt','if(x.hasReceipt)')+
    block('function bookingInstruction(', 'function copyRequisitesButton(')+
    block('function renderReceiptFeedback(', 'function receiptControl(')+
    block("if((x.waitSince||x.status==='Ожидает подтверждения')", 'if(!x.taker&&!inWork'),context);
  assert.equal(labels.includes('Отменить бронь'),admin);
  assert.equal(hint.hidden,true);
  assert.equal(vm.runInContext('bookingInstruction(x)',context),'Чек отправлен. Ждём подтверждения от получателя.');
  assert.equal(vm.runInContext("bookingInstruction({...x,id:'other'})",context),'Ждём подтверждения оплаты от получателя.');
  labels.length=0;
  vm.runInContext('appendWithdrawalActions(row,{id:"test",amountCents:300000,paidAt:123,canConfirm:true})',context);
  assert.equal(labels.includes('Отменить бронь'),admin);
});
