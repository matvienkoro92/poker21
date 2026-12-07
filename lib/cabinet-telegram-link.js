'use strict';

const {pipeline}=require('./redis');
const {linkedCabinetsKey}=require('./club-ledger-account');

const prefix='poker21:telegram-report:';
const accessKey='poker21:club-cabinet:access:v1';
const balanceKinds=['chat-balance','chat-balance-usd','payment-balance','payment-balance-usd'];
const historyKinds=['chat-balance-history','payment-merge-history'];
const call=async commands=>(await pipeline(commands,{context:'club.telegram-link',throwOnError:true})).map(row=>row.result);

const confirmLua=`
local previewRaw=redis.call('GET',KEYS[3])
if previewRaw~=ARGV[5] then return 'expired' end
local preview=cjson.decode(previewRaw)
if (redis.call('GET',KEYS[2]) or '')~=preview.binding then return 'changed' end
local access=cjson.decode(redis.call('GET',KEYS[4]) or '{}')
if not (access.clubs and access.clubs[ARGV[1]]) or (access.deletedClubs and access.deletedClubs[ARGV[1]]) then return 'changed' end
local links=redis.call('HGETALL',KEYS[1])
for i=1,#links,2 do
  if links[i]==ARGV[1] or links[i+1]==ARGV[2] then return 'linked' end
end
local cursor='0'
repeat
  local page=redis.call('SCAN',cursor,'MATCH',ARGV[6]..'*','COUNT',500)
  cursor=page[1]
  for _,key in ipairs(page[2]) do
    local current=redis.call('GET',key)
    if current then
      local ok,binding=pcall(cjson.decode,current)
      if ok and type(binding)=='table' and binding.type=='club' and tostring(binding.clubId)==ARGV[1] then return 'linked' end
    end
  end
until cursor=='0'
local totals={}
for i=5,12 do
  local value=redis.call('GET',KEYS[i]) or '0'
  if value~=preview.balances[i-4] then return 'changed' end
  if i%2==0 then totals[i]=string.format('%.0f',tonumber(value)+tonumber(preview.balances[i-5])) end
end
for i=13,16 do
  local kind=redis.call('TYPE',KEYS[i]).ok
  if kind~='none' and kind~='list' then return 'changed' end
end
for i=6,12,2 do
  redis.call('SET',KEYS[i],totals[i])
  redis.call('DEL',KEYS[i-1])
end
for i=13,16,2 do
  while redis.call('RPOPLPUSH',KEYS[i],KEYS[i+1]) do end
end
redis.call('HSET',KEYS[1],ARGV[1],ARGV[2])
redis.call('SET',KEYS[2],ARGV[3])
redis.call('DEL',KEYS[3],ARGV[4])
return 'ok'
`;

function amount(cents,currency){
  return (Number(cents)/100).toLocaleString('ru-RU')+(currency==='usd'?' $':' ₽');
}

async function handle({chatId,actor,clubId,confirm,accounts,name}){
  const source='club-'+clubId;
  const bindingPrefix=prefix+'club-chat:';
  const bindingKey=bindingPrefix+chatId;
  const pending='poker21:club-cabinet:telegram-link-preview:'+chatId+':'+actor;
  const ledgerKeys=balanceKinds.map(kind=>[source,chatId].map(id=>prefix+kind+':'+id)).flat();
  const [accessRaw,bindingRaw,previewRaw]=await call([['GET',accessKey],['GET',bindingKey],['GET',pending]]);
  const access=JSON.parse(accessRaw||'{}');
  if(!Object.hasOwn(access.clubs||{},clubId)||Object.hasOwn(access.deletedClubs||{},clubId))return 'Кабинет с таким ID не найден.';
  const current=JSON.parse(bindingRaw||'null');
  if(current?.type==='club'&&String(current.clubId)===clubId)return 'Группа уже привязана к этому кабинету.';
  if(current&&!(current.manual===true&&current.clubId==='manual-'+chatId.slice(1)))return 'У этой группы уже есть другая привязка.';
  const existing=await accounts(clubId);
  if(existing?.size!==1||!existing.has(source))return 'У кабинета уже есть другой счёт или группа.';
  const title=await name(clubId)||clubId;
  if(!confirm){
    const [values]=await call([['MGET',...ledgerKeys]]);
    const balances=values.map(value=>String(value??'0'));
    if(!balances.every(value=>/^-?\d+$/u.test(value)&&Math.abs(Number(value))<=450000000000000))return 'Не удалось сверить остатки.';
    await call([['SET',pending,JSON.stringify({clubId,binding:bindingRaw||'',balances}),'EX',600]]);
    const rows=balanceKinds.map((kind,i)=>{
      const currency=kind.endsWith('-usd')?'usd':'rub';
      return (i<2?'Основной':'Реквизиты')+' · '+amount(balances[2*i],currency)+' + '+amount(balances[2*i+1],currency)+' = '+amount(Number(balances[2*i])+Number(balances[2*i+1]),currency);
    });
    return ['Привязка кабинета «'+title+'»',...rows,'','Подтверди в течение 10 минут','/привязать кабинет '+clubId+' подтвердить'].join('\n');
  }
  if(!previewRaw||JSON.parse(previewRaw).clubId!==clubId)return 'Сначала запроси предпросмотр командой /привязать кабинет '+clubId;
  const binding=JSON.stringify({type:'club',clubId,club:title,manual:true,autoReport:false,boundBy:actor,boundAt:new Date().toISOString()});
  const keys=[linkedCabinetsKey,bindingKey,pending,accessKey,...ledgerKeys,...historyKinds.flatMap(kind=>[source,chatId].map(id=>prefix+kind+':'+id))];
  const [result]=await call([['EVAL',confirmLua,keys.length,...keys,clubId,chatId,binding,'poker21:club-cabinet:standalone:'+clubId,previewRaw,bindingPrefix]]);
  if(result==='ok')return 'Кабинет «'+title+'» привязан. Общие остатки и историю можно проверить командой /баланс.';
  if(result==='linked')return 'У кабинета или группы уже есть привязка.';
  return 'Данные изменились или истёк срок подтверждения. Запроси предпросмотр заново.';
}
module.exports={handle};
