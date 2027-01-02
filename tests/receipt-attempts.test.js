const test=require('node:test');
const assert=require('node:assert/strict');
const journal=require('../lib/receipt-attempts');
const body={item:'withdrawal:abc-123',attempt:'try-1',receipt:'private file',name:'secret.jpg',card:'sensitive',bytes:31};
function storage(){
  const rows=[];
  const run=async ([cmd])=>{
    if(cmd[0]==='LRANGE')return [rows.slice(cmd[2],cmd[3]+1)];
    assert.equal(cmd[0],'EVAL');
    assert.match(cmd[1],/EXPIRE/);
    rows.unshift(cmd[4]);return [1];
  };
  return {rows,run};
}
test('client cannot record a successful payment or inject file data',async()=>{
  const {run,rows}=storage();
  for(const code of ['saved','received','unknown'])assert.equal(await journal.client(run,{...body,code},'1','2'),false);
  for(const code of ['reading','sending','large','empty','format','busy','timeout','network','readError'])
    assert.ok(await journal.client(run,{...body,code},'1','2'));
  assert.doesNotMatch(rows.join(),/private file|secret|sensitive/);
  assert.equal(await journal.list(run,'bad',0,new Map()),null);
});
test('timeout on client does not overwrite server success',async()=>{
  const {run,rows}=storage();
  await journal.upload(run,body,'1','2',async()=>({ok:true}));
  await journal.client(run,{...body,code:'timeout'},'1','2');
  const page=await journal.list(run,'2027-01-02',0,new Map([['1','Club']]));
  assert.deepEqual(page.rows.map(r=>r.code),['timeout','saved','received']);
  assert.ok(page.rows.every(r=>r.club==='Club'&&r.attempt==='try-1'&&r.actor==='2'));
  assert.doesNotMatch(rows.join(),/private file|secret|sensitive/);
});
for(const [message,status,code] of [['Бронь больше недоступна.',409,'unavailable'],['Выберите JPEG',400,'badFile'],['secret',503,'service']]){
  test('preserves upload rejection: '+code,async()=>{
    const {run,rows}=storage();
    const error=Object.assign(Error(message),{status});
    await assert.rejects(journal.upload(run,body,'1','2',async()=>{throw error;}),e=>e===error);
    assert.deepEqual(rows.map(x=>JSON.parse(x).code),[code,'received']);
    assert.ok(!rows.join().includes(message));
  });
}
test('logging failure does not repeat or cancel operation',async()=>{
  let count=0;
  const result=await journal.upload(async()=>{throw Error();},body,'1','2',async()=>++count);
  assert.equal(result,1);assert.equal(count,1);
});
