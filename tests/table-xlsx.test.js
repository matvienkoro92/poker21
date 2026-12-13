const { test } = require('node:test');
const assert = require('node:assert/strict');
const { workbook } = require('../lib/table-xlsx');
test('XLSX contains typed numbers, escaped literal strings, filters and freeze pane',()=>{
  const bytes=workbook(['ID','Сумма','Ник'],[['001',-123.45,'=SUM(A1)&<x>']]);
  assert.equal(bytes.readUInt32LE(0),0x04034b50);
  const text=bytes.toString();
  assert.match(text,/<v>-123.45<\/v>/);
  assert.match(text,/001<\/t>/);
  assert.match(text,/=SUM\(A1\)&amp;&lt;x&gt;/);
  assert.doesNotMatch(text,/<f>/);
  assert.match(text,/autoFilter ref="A1:C2"/);
  assert.match(text,/state="frozen"/);
});

const historyHeaders = ['Клуб / союз','Счёт','Дата UTC','Валюта','Действие','Сумма','Автор / контрагент','Комментарий','Комиссия (учтена)'];
test('settlement footer sums the seven AF UNION entries without deducting commission twice',()=>{
  const rows = [[19800,200],[5445,55],[29700,300],[-30000],[19800,200],[-20000],[-2750]]
    .map(([amount,fee])=>['AF UNION','Реквизиты','','RUB','adjust',amount,'','',fee?'Комиссия 1%: −'+fee+',00 ₽':'']);
  const xml=workbook(historyHeaders,rows).toString();
  assert.match(xml,/Итого/);
  assert.match(xml,/F9" s="3"><v>21995</);
  assert.match(xml,/I9" s="3"><v>-755</);
  assert.match(xml,/autoFilter ref="A1:I8"/);
});
test('separate currency totals, historical commissions and empty exports',()=>{
  const rows=[['A','Реквизиты','','USD','adjust',0.10,'','','Комиссия 1%: −0,01 $'],
    ['A','Основной','','RUB','adjust',2000,'','','Комиссия 1% · 1 234,56 ₽'],
    ['A','Основной','','USD','adjust',0.20,'','','']];
  const xml=workbook(historyHeaders,rows).toString();
  assert.match(xml,/F5" s="3"><v>0.3</);
  assert.match(xml,/I5" s="3"><v>-0.01</);
  assert.match(xml,/F6" s="3"><v>2000</);
  assert.match(xml,/I6" s="3"><v>-1234.56</);
  assert.doesNotMatch(workbook(historyHeaders,[]).toString(),/Итого/);
});
