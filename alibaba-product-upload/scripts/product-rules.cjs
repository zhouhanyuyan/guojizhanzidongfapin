#!/usr/bin/env node
'use strict';
// Pure local calculation and validation: no network, writes or browser operations.
const fs = require('node:fs');
const assert = require('node:assert/strict');

function decimal(value, label) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,16}(?:\.\d{1,9})?$/.test(text)) throw new Error(label + ': use a positive plain decimal, up to 9 decimal places');
  const [whole, fraction = ''] = text.split('.');
  const n = BigInt(whole + fraction);
  if (n <= 0n) throw new Error(label + ': must be greater than zero');
  return { n, d: 10n ** BigInt(fraction.length), places: fraction.length };
}
function format(n, places) {
  if (!places) return String(n);
  const s = String(n).padStart(places + 1, '0');
  return s.slice(0, -places) + '.' + s.slice(-places);
}
function rounded(n, d, places) {
  const scaled = n * 10n ** BigInt(places);
  return format(scaled / d + (scaled % d * 2n >= d ? 1n : 0n), places);
}
function scan(text) {
  const clean = String(text).normalize('NFKD').replace(/\p{M}/gu, '');
  const exact = clean.match(/战术|戰術|軍用|军用|軍事|军事|作战|作戰|\b(?:tactic\w*|militar\w*|cordura\w*|army\w*|armies|combat\w*)\b/gi) || [];
  const compact = clean.toLowerCase().replace(/[^a-z]/g, '');
  const suspicious = ['tactical','military','cordura','army','combat'].filter(w => compact.includes(w));
  return { exact: [...new Set(exact)], review: suspicious };
}
function normalize(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Input must be a JSON object');
  if (!['CNY','RMB','USD'].includes(input.currency)) throw new Error('Missing/unsupported currency; explicitly specify CNY, RMB or USD');
  if (input.priceUnit !== 'yard') throw new Error('Price must explicitly be per yard; ask before converting other units');
  if (!Array.isArray(input.tiers) || !input.tiers.length) throw new Error('At least one real price tier is required');
  let previous = 0;
  const tiers = input.tiers.map((tier, i) => {
    const qty = tier?.quantity;
    if (!Number.isSafeInteger(qty) || qty < 1 || qty <= previous) throw new Error('Tier quantities must be positive, strictly increasing integers');
    if (i === 0 && qty !== 1) throw new Error('First tier conflicts with fixed MOQ 1; ask user');
    previous = qty;
    const p = decimal(tier.price, 'tier price');
    const price = input.currency === 'USD' ? rounded(p.n, p.d, 2) : rounded(p.n * 2n, p.d * 13n, 2);
    if (price === '0.00') throw new Error('Rounded price is zero; confirm source data');
    return { minQuantityYards: qty, priceUsdPerYard: price };
  });
  const gsm = decimal(input.gsm, 'gsm');
  let gross = format(gsm.n + 100n * gsm.d, gsm.places + 3);
  while (gross.endsWith('0') && gross.split('.')[1].length > 3) gross = gross.slice(0, -1);
  if (!input.width || !['cm','in'].includes(input.width.unit)) throw new Error('Width needs explicit cm or in unit');
  const width = decimal(input.width.value, 'width');
  const inches = input.width.unit === 'cm' ? rounded(width.n * 100n, width.d * 254n, 0) : format(width.n, width.places);
  if (Number(inches) <= 0) throw new Error('Width rounds to zero');
  if (typeof input.title !== 'string' || !input.title.trim()) throw new Error('Generated English title is required');
  const title = input.title.trim().replace(/\s+/g, ' ');
  if (/[^\x20-\x7E]/.test(title)) throw new Error('Title must use English/ASCII characters');
  if (title.length > 128) throw new Error('Title exceeds 128 characters including spaces');
  if (input.texts !== undefined && (!Array.isArray(input.texts) || input.texts.some(x => typeof x !== 'string'))) throw new Error('texts must be an array of listing strings');
  const checks = [title, ...(input.texts || [])].map(scan);
  const exact = checks.flatMap(x => x.exact);
  if (exact.length) throw new Error('Forbidden listing wording: ' + [...new Set(exact)].join(', '));
  const review = [...new Set(checks.flatMap(x => x.review))];
  return {
    title, titleLength: title.length, tiers, widthInches: inches + '"', grossWeightKg: gross,
    fixed: {province:'Guangdong',brand:'SEMATIC',supplyType:'In-Stock Items',color:'In-Stock Colors',unit:'Yard/Yards',stock:5000,moqYards:1,leadTimeQuantity:100,leadTimeDays:7,packageCm:{length:30,width:25,height:5},logistics:'普货'},
    warnings: review.length ? ['Review possible disguised forbidden words/false positives manually: ' + review.join(', ')] : [],
    requiresFactAndSemanticReview: true
  };
}
function selfTest() {
  const base = {title:'40D Waterproof Nylon Oxford Fabric PU Coated for Bags and Luggage',currency:'USD',priceUnit:'yard',tiers:[{quantity:1,price:'1.54'},{quantity:100,price:'0.86'}],gsm:'60',width:{value:'150',unit:'cm'}};
  const out = normalize(base);
  assert.equal(out.grossWeightKg,'0.160');
  assert.equal(out.widthInches,'59"');
  assert.deepEqual(out.tiers.map(x=>x.priceUsdPerYard),['1.54','0.86']);
  assert.equal(out.tiers.length,2);
  assert.equal(normalize({...base,currency:'CNY',tiers:[{quantity:1,price:'10'}]}).tiers[0].priceUsdPerYard,'1.54');
  assert.equal(normalize({...base,currency:'RMB',tiers:[{quantity:1,price:'0.065'}]}).tiers[0].priceUsdPerYard,'0.01');
  assert.equal(normalize({...base,tiers:[{quantity:1,price:'1.005'}]}).tiers[0].priceUsdPerYard,'1.01');
  assert.equal(normalize({...base,width:{value:'59',unit:'in'}}).widthInches,'59"');
  assert.equal(normalize({...base,gsm:'60.5'}).grossWeightKg,'0.1605');
  assert.equal(normalize({...base,title:'A'.repeat(128)}).titleLength,128);
  for (const invalid of [
    {...base,currency:undefined}, {...base,priceUnit:'meter'},
    {...base,tiers:[{quantity:100,price:'1'}]},
    {...base,tiers:[{quantity:1,price:'1'},{quantity:1,price:'0.8'}]},
    {...base,tiers:[{quantity:1,price:'-1'}]},
    {...base,title:'A'.repeat(129)}, {...base,title:'Military Nylon Fabric'},
    {...base,texts:['Cordura Army Combat fabric']}, {...base,texts:['军用面料']},
    {...base,tiers:[{quantity:1,price:'0.001'}]}
  ]) assert.throws(()=>normalize(invalid));
  assert.ok(normalize({...base,title:'T a c t i c a l Fabric'}).warnings.length);
  assert.deepEqual(normalize({...base,tiers:[{quantity:1,price:'10'},{quantity:100,price:'8'},{quantity:1000,price:'6'}],currency:'CNY'}).tiers.map(x=>x.priceUsdPerYard),['1.54','1.23','0.92']);
  console.log('PASS: exact decimal conversion/half-up, USD preservation, tier/MOQ checks, width, gross weight, title length, forbidden wording and missing-input failures');
}
if (require.main === module) {
  try {
    const arg = process.argv[2];
    if (arg === '--self-test') selfTest();
    else if (arg === '--help') console.log('node product-rules.cjs [input.json | --self-test]\nWithout a path reads JSON from stdin. Required: title (English <=128 chars), currency (CNY/RMB/USD), priceUnit ("yard"), tiers ([{quantity:1,price:"10"}]), gsm ("60"), width ({value:"150",unit:"cm" or "in"}). Optional texts: array of listing strings. Human fact/semantic review is required.');
    else console.log(JSON.stringify(normalize(JSON.parse(fs.readFileSync(arg || 0,'utf8').replace(/^\uFEFF/,''))),null,2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { normalize, scan };
