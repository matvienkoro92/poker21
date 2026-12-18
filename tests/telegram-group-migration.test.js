const test=require('node:test');
const assert=require('node:assert/strict');
const {migrationPair,command}=require('../lib/telegram-group-migration');

test('both Telegram migration service events address the same ledger movement',()=>{
  const pair=['-123','-100789'];
  assert.deepEqual(migrationPair({chat:{id:-123,type:'group'},migrate_to_chat_id:-100789}),pair);
  assert.deepEqual(migrationPair({chat:{id:-100789,type:'supergroup'},migrate_from_chat_id:-123}),pair);
  const [, ,n,...args]=command(...pair);
  assert.equal(n,16);
  assert.deepEqual(args.slice(n),pair);
  for(let i=2;i<n;i+=2)assert.equal(args[i].replace(':-123',':-100789'),args[i+1]);
});

test('ignores normal, forwarded, private and invalid migration messages',()=>{
  const chat={type:'group',id:-123};
  for(const msg of [{chat,text:'migrate_to_chat_id: -100789'},{chat,migrate_to_chat_id:-2},
    {chat,migrate_to_chat_id:-100789,forward_origin:{}},{chat:{type:'private',id:-123},migrate_to_chat_id:-100789}]){
    assert.equal(migrationPair(msg),null);
  }
  assert.throws(()=>command('-1','-1'));
});
