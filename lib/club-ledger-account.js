'use strict';

const legacyAccount = 'club-715595';
const sharedAccount = '-5234654275';

// The cabinet keeps the Pokerrates club identity; its ledger belongs to Rbpoker.
function ledgerAccount(account) {
  return String(account) === legacyAccount ? sharedAccount : String(account);
}

module.exports = { ledgerAccount, legacyAccount, sharedAccount };

const prefix = 'poker21:telegram-report:';
const balanceKinds = ['chat-balance', 'chat-balance-usd', 'payment-balance', 'payment-balance-usd'];
const historyKinds = ['chat-balance-history', 'payment-merge-history'];
const keys = [...balanceKinds, ...historyKinds]
  .flatMap(kind => [legacyAccount, sharedAccount].map(account => prefix + kind + ':' + account));

const mergeLua = `
local amounts = {}
for i=1,8,2 do
  local source=redis.call('GET',KEYS[i]) or '0'
  local target=redis.call('GET',KEYS[i+1]) or '0'
  if not string.match(source,'^%-?%d+$') or not string.match(target,'^%-?%d+$') then
    return redis.error_reply('Invalid shared balance')
  end
  local a,b=tonumber(source),tonumber(target)
  if math.abs(a)>900000000000000 or math.abs(b)>900000000000000 then
    return redis.error_reply('Shared balance out of range')
  end
  amounts[i]=a~=0 and source or false
end
for i=9,12 do
  local kind=redis.call('TYPE',KEYS[i]).ok
  if kind~='none' and kind~='list' then return redis.error_reply('Invalid shared history') end
end
for i=1,8,2 do
  if amounts[i] then
    redis.call('INCRBY',KEYS[i+1],amounts[i])
    redis.call('DEL',KEYS[i])
  end
end
for i=9,12,2 do
  while redis.call('RPOPLPUSH',KEYS[i],KEYS[i+1]) do end
end
return 1
`;

async function mergeSharedLedger(account, pipeline) {
  if (ledgerAccount(account) !== sharedAccount) return;
  const rows = await pipeline([['EVAL', mergeLua, keys.length, ...keys]],
    { context: 'rbpoker.shared-ledger', timeoutMs: 3500, throwOnError: true });
  if (Number(rows?.[0]?.result) !== 1) throw Error('Не удалось сверить общий баланс Rbpoker');
}

module.exports.mergeSharedLedger = mergeSharedLedger;
