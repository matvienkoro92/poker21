'use strict';

const unifiedClubAccounts = new Map([
  ['7777777', '-1004358331425'],
  ['11649684136768', '-5425997045'],
  ['988232', '-5300109081'],
  ['22705583094171', '-5130145400'],
  ['83559602071233', '-5140873746'], // Se Raa
  ['91393501326111', '-5131080779'], // RedBull
]);

function cabinetAccount(account) {
  const id = String(account);
  return id.startsWith('club-') ? unifiedClubAccounts.get(id.slice(5)) || id : id;
}

// Cabinet identities retain their own access and use the corresponding union ledger.
const ledgerAliases = Object.freeze({
  ...Object.fromEntries([...unifiedClubAccounts].map(([club, chat]) => ['club-' + club, chat])),
  'club-715595': '-5234654275', // Pokerrates / Rbpoker
  'club-380971': '-5039325285', // BRO.POKER club / union
  'club-591373': '-5553156474', // ALL FRIENDS PLUS / AF UNION
});
const legacyByLedger = new Map(Object.entries(ledgerAliases).map(([alias, ledger]) => [ledger, alias]));

function ledgerAccount(account) {
  const id = String(account);
  return Object.hasOwn(ledgerAliases, id) ? ledgerAliases[id] : id;
}

// ALL FRIENDS PLUS already displays the AF UNION main balance through its cabinet link.
const requisitesOnlyAliases = new Set(['club-591373']);

function mainLedgerAccount(account) {
  const id = String(account);
  return requisitesOnlyAliases.has(id) ? id : ledgerAccount(id);
}

function ledgerPeer(account) {
  const id = String(account);
  const canonical = ledgerAccount(id);
  return canonical === id ? legacyByLedger.get(id) : canonical;
}

const prefix = 'poker21:telegram-report:';
const mainBalanceKinds = ['chat-balance', 'chat-balance-usd'];
const requisiteBalanceKinds = ['payment-balance', 'payment-balance-usd'];

const mergeLua = `
local amounts = {}
local balanceKeys = tonumber(ARGV[1])
for i=1,balanceKeys,2 do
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
for i=balanceKeys+1,#KEYS do
  local kind=redis.call('TYPE',KEYS[i]).ok
  if kind~='none' and kind~='list' then return redis.error_reply('Invalid shared history') end
end
for i=1,balanceKeys,2 do
  if amounts[i] then
    redis.call('INCRBY',KEYS[i+1],amounts[i])
    redis.call('DEL',KEYS[i])
  end
end
for i=balanceKeys+1,#KEYS,2 do
  while redis.call('RPOPLPUSH',KEYS[i],KEYS[i+1]) do end
end
return 1
`;

async function mergeSharedLedger(account, pipeline) {
  const canonical = ledgerAccount(account);
  const alias = legacyByLedger.get(canonical);
  if (!alias) return;
  const requisitesOnly = requisitesOnlyAliases.has(alias);
  const balanceKinds = requisitesOnly ? requisiteBalanceKinds : [...mainBalanceKinds, ...requisiteBalanceKinds];
  const historyKinds = requisitesOnly ? ['payment-merge-history'] : ['chat-balance-history', 'payment-merge-history'];
  const keys = [...balanceKinds, ...historyKinds]
    .flatMap(kind => [alias, canonical].map(id => prefix + kind + ':' + id));
  const rows = await pipeline([['EVAL', mergeLua, keys.length, ...keys, balanceKinds.length * 2]],
    { context: 'club.shared-ledger', timeoutMs: 3500, throwOnError: true });
  if (Number(rows?.[0]?.result) !== 1) throw Error('Не удалось сверить общий баланс клуба и союза');
}

module.exports = { cabinetAccount, unifiedClubAccounts, ledgerAccount, mainLedgerAccount, ledgerPeer, ledgerAliases, mergeSharedLedger };
