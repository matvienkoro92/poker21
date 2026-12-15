"use strict";

const example = "/посчитать 40000 курс 87,5";
const hint = "Укажите сумму в рублях и положительный курс. Например: " + example;

function calculateUsd(text) {
  const command = /^\/посчитать(?:@poker21app_bot)?\s+(.+)$/iu.exec(String(text || "").trim());
  if (!command) return null;
  const parts = /^(\d{1,15}|\d{1,3}(?:[ \u00a0\u202f]\d{3}){1,4})(?:[.,](\d{1,2}))?\s*₽?\s+курс\s+(\d{1,9})(?:[.,](\d{1,6}))?$/iu.exec(command[1]);
  if (!parts) return hint;
  const [, whole, fraction = "", rate, decimals = ""] = parts;
  const rubles = BigInt(whole.replace(/\s/g, ""));
  const kopecks = rubles * 100n + BigInt(fraction.padEnd(2, "0"));
  const divisor = BigInt(rate + decimals);
  if (!kopecks || !divisor) return hint;
  // Round once to the nearest cent, including exact half-cent values.
  const cents = (kopecks * 10n ** BigInt(decimals.length) + divisor / 2n) / divisor;
  const amount = rubles.toLocaleString("ru-RU") + (fraction ? "," + fraction.padEnd(2, "0") : "");
  const price = BigInt(rate).toString() + (decimals ? "," + decimals : "");
  const dollars = (cents / 100n).toLocaleString("ru-RU") + "," + String(cents % 100n).padStart(2, "0");
  return amount + " ₽ ÷ " + price + " = " + dollars + " $";
}

module.exports = { calculateUsd, example };
