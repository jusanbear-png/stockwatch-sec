// 한·미 점수식 일치 시험: shared/parity_cases.json의 기대값과 한국 FLib.scoreContinuous 결과를 비교
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = { console }; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../src/Fund.gs', 'utf8').replace(/^var FLib/m, 'this.FLib'), ctx);
const P = JSON.parse(fs.readFileSync(__dirname + '/../../shared/parity_cases.json', 'utf8')), c = P.cfg;
let n = 0;
P.cases.forEach((t) => {
  const m = Object.assign({}, t.m, { ret: t.m.ret.map((v) => ({ total: v, divOnly: v, known: true })) });
  const sroe = t.sector_roe_samples ? ctx.FLib.median(t.sector_roe_samples) : t.sector_roe;
  if (t.sector_roe_samples) { assert.ok(Math.abs(sroe - t.sector_roe) < 1e-9, t.name + ' sector_roe 중앙값 불일치'); n++; }
  const S = ctx.FLib.scoreContinuous(m, { sectorRoe: sroe, sectorPerMed: t.sec_per, sectorPbrMed: t.sec_pbr, valuePct: c.value_pct, valZero: c.val_zero, shrMin: c.shr_min, ndMax: c.nd_max, q2Full: c.q2_full, q2Max: c.q2_max, g1CagrMax: c.g1_cagr_max });
  Object.keys(t.expect).forEach((k) => {
    const e = t.expect[k], g = S[k];
    if (e === 'N/A') assert.ok(typeof g !== 'number', t.name + ' ' + k + ' 기대 N/A, 실제 ' + g);
    else assert.ok(Math.abs(g - e) < 1e-3, t.name + ' ' + k + ' 기대 ' + e + ', 실제 ' + g);
    n++;
  });
});
console.log('parity ' + n + ' checks passed');
