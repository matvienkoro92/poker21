const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require.resolve('../lib/api-handlers/telegram-report-webhook'), 'utf8');
function fixture(rub, usd, status='ok') {
  const ctx = vm.createContext({
    isRedisConfigured:()=>true, mergeSharedLedger:async()=>{}, refreshMenu:async()=>{}, telegram:()=>{},
    chatBalanceKey:()=>'rub', chatBalanceUsdKey:()=>'usd', chatBalanceHistoryKey:()=>'history',
    UNRECORDED_BALANCE_OPERATIONS_KEY:'ledger', formatRake:String,
    redisPipeline:async commands=>{
      if(commands[0][0]==='GET') return [{result:rub},{result:usd}];
      const [op,script,count,...args]=commands[0];
      assert.equal(op,'EVAL');
      assert.match(script,/redis.call\('SET',KEYS\[2\],ARGV\[6\]\)/);
      ctx.args=args.slice(count);
      return [{result:status}];
    }
  });
  for(const name of ['parseBalanceCommand','convertChatBalance','formatBalanceAmount']){
    const start=code.indexOf((name==='convertChatBalance'?'async ':'')+'function '+name+'(');
    vm.runInContext(code.slice(start,code.indexOf('\n}',start)+2),ctx);
  }
  ctx.run=payload=>ctx.convertChatBalance(123,{message_id:4,from:{id:5}},{club:'test'},ctx.parseBalanceCommand('/баланс '+payload));
  return ctx;
}
const dollars='перевести доллары в рубли курс 87,2';
const rubles='перевести рубли в доллары курс 87.2';
for(const [command,rub,usd,r,u] of [
  [dollars,500,-10000,-871500,0],[dollars,-500,10000,871500,0],
  [dollars,-500,-10000,-872500,0],[dollars,0,-10000,-872000,0],
  [rubles,-872000,500,0,-9500],[rubles,872000,-500,0,9500],
  [rubles,-872000,-500,0,-10500],[rubles,-872000,0,0,-10000],
  ['перевести рубли в доллары курс 2',-1,0,0,-1],
  ['пересчитать курс 87,2',0,100,8720,0]
]) test(command+' '+rub+' '+usd,async()=>{
  const ctx=fixture(rub,usd);
  const text=await ctx.run(command);
  assert.deepEqual(text.split('\n').slice(1),[
    'Основной баланс: '+ctx.formatBalanceAmount(r,'₽'),
    'Основной баланс: '+ctx.formatBalanceAmount(u,'$')
  ]);
  const [a,b,c,entry,operation,d,source]=ctx.args;
  assert.deepEqual([a,b,c,d,source].map(Number),[rub,usd,r,u,command.includes('в доллары')?rub:usd]);
  for(const data of [entry,operation].map(s=>JSON.parse(s))){
    assert.deepEqual([data.cents,data.usdCents,data.rub.cents,data.usd.cents],[r,u,r-rub,u-usd]);
  }
});
test('reject invalid directions and rates, retain mutual settlement',()=>{
  const {parseBalanceCommand:parse}=fixture();
  for(const rate of ['0','-1','1.00001','','87,2 100$']){
    assert.equal(parse('/баланс перевести рубли в доллары курс '+rate).action,'invalid');
  }
  assert.equal(parse('/баланс перевести рубли в рубли курс 87').action,'invalid');
  assert.equal(parse('/баланс сократить курс 87,2').action,'reduce');
});
test('do not erase tiny amounts, handle duplicate and concurrent edits',async()=>{
  const tiny=fixture(-1,500);
  assert.match(await tiny.run(rubles),/слишком мала/);
  assert.equal(tiny.args,undefined);
  assert.match(await fixture(0,100,'empty').run(rubles),/Рублёвый баланс/);
  assert.match(await fixture(100,0,'duplicate').run(rubles),/уже выполнен/);
  assert.match(await fixture(100,0,'changed').run(rubles),/изменился/);
});

test('short conversion commands use the same balance handler in both directions', () => {
  const {parseBalanceCommand: parse} = fixture();
  for (const payload of ['доллары в рубли курс 87', 'рубли в доллары курс 87,2']) {
    const expected = parse('/баланс перевести ' + payload);
    assert.equal(expected.action, 'convert');
    assert.deepEqual(parse('/перевести ' + payload), expected);
    assert.deepEqual(parse('/перевести@Poker21_bot ' + payload), expected);
  }
  assert.equal(parse('/перевести доллары в рубли курс 0').action, 'invalid');
  assert.equal(parse('/перевести 100р'), null);
});
