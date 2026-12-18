'use strict';

const links='poker21:club-cabinet:telegram-links';
const redirects='poker21:telegram-report:group-migrations:v1';
const prefix='poker21:telegram-report:';
const kinds=['club-chat','chat-balance','chat-balance-usd','payment-balance','payment-balance-usd','chat-balance-history','payment-merge-history'];

function migrationPair(message){
  if(!message?.chat || message.forward_origin || message.forward_date || message.is_automatic_forward)return null;
  const old=message.chat.type==='group' && message.migrate_to_chat_id ? message.chat.id : message.chat.type==='supergroup' && message.migrate_from_chat_id;
  const next=message.migrate_to_chat_id || message.chat.id;
  if(!/^-[1-9]\d*$/.test(old)||!/^-100\d+$/.test(next)||String(old)===String(next))return null;
  return [String(old),String(next)];
}

// RENAME preserves balances and ordered lists exactly. Validate every destination
// before the first write. The second Telegram service message is a no-op.
const script=`
local old,new=ARGV[1],ARGV[2]
local previous=redis.call('HGET',KEYS[2],old)
if previous then return previous==new and 'already' or 'conflict' end
if redis.call('HEXISTS',KEYS[2],new)==1 then return 'conflict' end
local source=redis.call('GET',KEYS[3])
if not source then return 'unbound' end
local club=cjson.decode(source)
if not club.clubId or club.type~='club' then return 'unsupported' end
local id=tostring(club.clubId)
local dest=redis.call('GET',KEYS[4])
if dest then
  local target=cjson.decode(dest)
  if target.type~='club' or tostring(target.clubId)~=id then return 'conflict' end
end
local all=redis.call('HGETALL',KEYS[1])
for i=1,#all,2 do
  if (all[i+1]==old or all[i+1]==new) and all[i]~=id then return 'conflict' end
end
local linked=redis.call('HGET',KEYS[1],id)
if linked and linked~=old and linked~=new then return 'conflict' end
for i=5,#KEYS,2 do
  if redis.call('EXISTS',KEYS[i+1])==1 then return 'conflict' end
end
for i=3,#KEYS,2 do
  if redis.call('EXISTS',KEYS[i])==1 then redis.call('RENAME',KEYS[i],KEYS[i+1]) end
end
if linked==old then redis.call('HSET',KEYS[1],id,new) end
redis.call('HSET',KEYS[2],old,new)
return 'moved'`;

function command(old,next){
  if(!migrationPair({chat:{id:old,type:'group'},migrate_to_chat_id:next}))throw Error('Invalid migration');
  const keys=[links,redirects,...kinds.flatMap(kind=>[old,next].map(id=>prefix+kind+':'+id))];
  return ['EVAL',script,keys.length,...keys,old,next];
}

module.exports={migrationPair,command,redirects};
