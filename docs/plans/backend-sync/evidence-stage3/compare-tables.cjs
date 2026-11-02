const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const [first, second] = process.argv.slice(2);
if (!first || !second) throw new Error('Usage: node compare-tables.cjs BEFORE.json AFTER.json');
const a = JSON.parse(fs.readFileSync(first, 'utf8')).tables;
const b = JSON.parse(fs.readFileSync(second, 'utf8')).tables;
const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
let differences = 0;
for (const name of names) {
  const equal = isDeepStrictEqual(a[name], b[name]);
  if (!equal) differences++;
  console.log(`${name}: ${equal ? 'MATCH' : 'DIFF'}`);
}
console.log(`Tables: ${names.length}; differences: ${differences}`);
if (differences) process.exitCode = 1;
