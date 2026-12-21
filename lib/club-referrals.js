'use strict';

const accessKey = 'poker21:club-cabinet:access:v1';
const prefix = 'poker21:club-referrals:';

// Resolve the rule at confirmation time, including for delayed withdrawal imports.
function updateRule(state, child, parent, percent, previous, now = new Date().toISOString()) {
  const find = id => Object.hasOwn(state.clubs, id);
  if (!find(child) || (parent && !find(parent))) throw Error('Клуб не найден.');
  if (parent && !/^\d{1,3}(?:[.,]\d{1,2})?$/.test(String(percent))) throw Error('Укажите процент с точностью до сотых.');
  const bp = parent ? Math.round(Number(String(percent).replace(',', '.')) * 100) : 0;
  if (bp > 10000) throw Error('Процент превышает 100%.');
  const history = state.clubs[child].referralRules ||= [];
  if ((history.at(-1)?.at || '') !== previous) throw Error('Настройки изменились. Откройте список заново.');
  const visited = new Set([child]);
  for (let id = parent; id; id = state.clubs[id]?.referralRules?.at(-1)?.parent) {
    if (visited.has(id)) throw Error('Клубы нельзя закрепить друг за другом по кругу.');
    visited.add(id);
  }
  const rule = {parent, bp, at:now};
  history.push(rule);
  return rule;
}

// Runs inside each settlement script after its duplicate and validity checks.
const lua = `
local function creditReferral(child, gross, currency, at, operation, fee, childName)
  if fee<=0 or not child then return end
  local state=cjson.decode(redis.call('GET','${accessKey}') or '{}')
  local club=(state.clubs or {})[tostring(child)]
  if not club then return end
  local rules=club.referralRules or {}
  for i=#rules,1,-1 do
    local rule=rules[i]
    if rule.at<=at then
      local credit=math.floor((gross*rule.bp+5000)/10000)
      if rule.parent~='' then
        local base='${prefix}'..rule.parent
        currency=currency=='usd' and 'usd' or 'rub'
        local field=tostring(child)..':'..currency
        local existing=redis.call('HMGET',base,currency,field..':gross',field..':credit')
        local balance=tonumber(existing[1] or '0')+credit
        local turnover=tonumber(existing[2] or '0')+gross
        local commission=tonumber(existing[3] or '0')+credit
        local kind=redis.call('TYPE',base..':history').ok
        if kind~='none' and kind~='list' then error('Invalid referral history') end
        local entry=cjson.encode({child=tostring(child),gross=gross,currency=currency,at=at,id=operation,bp=rule.bp,credit=credit})
        redis.call('HSET',base,currency,string.format('%.0f',balance),field..':gross',string.format('%.0f',turnover),field..':credit',string.format('%.0f',commission))
        if credit>0 then
          redis.call('LPUSH',base..':history',entry)
          local eventId='referral-credit:'..operation
          local event={kind='referral-credit',clubId=rule.parent,child=childName or tostring(child),credit=credit,currency=currency,balance=balance}
          redis.call('SET','poker21:financial-outbox:'..eventId,cjson.encode(event))
          redis.call('ZADD','poker21:financial-outbox:due',0,eventId)
        end
        return {parent=rule.parent,credit=credit,bp=rule.bp}
      end
      return
    end
  end
end
`;
function parseRows(rows,names){
  return rows.map(raw=>{
    const row=JSON.parse(raw);
    return {...row,name:names.get(row.child)||row.child};
  });
}
async function history(clubId,run,names){
  const [rows]=await run([['LRANGE',prefix+clubId+':history',0,49]]);
  return parseRows(rows,names);
}
// Only seed clubs without a rule history. An explicit unlink is a saved rule too.
function seedKampashka(state, now = new Date().toISOString()) {
  const parent = '680649';
  const children = ['342648', '535731', '180213', '7777777'];
  if (!state?.clubs || state.deletedClubs?.[parent]) return false;
  let changed = false;
  for (const id of children) {
    if (state.deletedClubs?.[id] || state.clubs[id]?.referralRules?.length) continue;
    const visited = new Set([id]);
    let cursor = parent;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      cursor = state.clubs[cursor]?.referralRules?.at(-1)?.parent;
    }
    if (cursor) continue;
    state.clubs[parent] ||= {owner:null, staff:[]};
    state.clubs[id] ||= {owner:null, staff:[]};
    updateRule(state, id, parent, 0, '', now);
    changed = true;
  }
  return changed;
}

function directReferrals(clubId,state,names) {
  return Object.entries(state.clubs).flatMap(([id, club]) => {
    const rule = club.referralRules?.at(-1);
    return rule?.parent === clubId ? [{id, name:names.get(id) || id, bp:rule.bp}] : [];
  }).sort((a,b) => a.name.localeCompare(b.name,'ru'));
}
async function balance(clubId, history, run, state, names) {
  const key = prefix + clubId;
  const children = history ? directReferrals(clubId,state,names) : [];
  const fields = children.flatMap(({id}) => ['rub:gross','usd:gross','rub:credit','usd:credit'].map(field => id+':'+field));
  const commands = [['HMGET', key, 'rub','usd',...fields]];
  if (history) commands.push(['LRANGE',key+':history',0,49]);
  const [amounts, rawRows] = await run(commands);
  const rows=parseRows(rawRows||[],names);
  children.forEach((child,index) => {
    const offset = 2 + index * 4;
    [child.grossRub,child.grossUsd,child.creditRub,child.creditUsd] = amounts.slice(offset,offset+4).map(Number);
  });
  return {rub:Number(amounts[0]), usd:Number(amounts[1]), rows, children};
}
module.exports = {seedKampashka, directReferrals, accessKey, updateRule, lua, balance, history};
