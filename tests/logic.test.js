// Loads the browser script js/logic.js into a sandbox and checks the scoring helpers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(globals = {}) {
    const ctx = vm.createContext({ ...globals });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'logic.js'), 'utf8'), ctx);
    return ctx;
}

test('industry detection matches whole words and prefers the most specific keyword', () => {
    const L = load();
    const ind = (name) => vm.runInContext(`detectIndustry(${JSON.stringify({ type: 'STOCK', name })})`, L);
    assert.equal(ind('Bajaj Auto Ltd'), 'AUTO');
    assert.equal(ind('Sundaram Finance Ltd'), 'BANKING');
    assert.equal(ind('Sun Pharmaceutical Industries'), 'PHARMA');
    assert.equal(ind('Switching Technologies'), 'GENERAL'); // "ITC" inside a word is not ITC
    assert.equal(ind('ITC Ltd'), 'FMCG');
});

test('ETF trend score needs a real 52-week range and never returns NaN', () => {
    const L = load();
    const score = (d) => vm.runInContext(`calculateFundamentalScore(${JSON.stringify(d)})`, L);
    assert.equal(score({ type: 'ETF', source: 'Google', price: 100, technicals: { high52: 100 } }), null);
    assert.equal(score({ type: 'ETF', source: 'Google', price: 100, technicals: { high52: 100, low52: 100 } }), null);
    const s = score({ type: 'ETF', source: 'Google', price: 90, technicals: { high52: 100, low52: 80 } });
    assert.ok(Number.isFinite(s.total));
    assert.equal(s.total, Math.round(20 + 50 * 0.7));
});

test('a big 1-year price run does not raise the moat or lower the risk score', () => {
    const L = load();
    const base = { type: 'STOCK', name: 'Example Industries', roe: 14, roce: 16, growth: 9, profitGrowth: 9, opm: 13, pe: 30, mcap: 3000, beta: 1.4 };
    const calm = vm.runInContext(`calculateFundamentalScore(${JSON.stringify({ ...base, returns: { r1y: 5 } })})`, L);
    const hot = vm.runInContext(`calculateFundamentalScore(${JSON.stringify({ ...base, returns: { r1y: 80 } })})`, L);
    assert.equal(hot.moat, calm.moat);
    assert.equal(hot.risk, calm.risk);
});

test('price-only stocks are scored on returns and have no Porter score', () => {
    const L = load();
    const d = { type: 'STOCK', priceOnly: true, name: 'X', price: 10, returns: { r1y: 12, r3y: 9, r5y: 9 } };
    const s = vm.runInContext(`calculateFundamentalScore(${JSON.stringify(d)})`, L);
    assert.equal(s.explanation, 'Based on Returns');
    assert.equal(vm.runInContext(`calculatePortersScore(${JSON.stringify(d)})`, L), null);
    assert.equal(vm.runInContext(`calculateDataConfidence(${JSON.stringify(d)})`, L), 'Low');
});

test('mutual fund returns ignore bad NAV rows', () => {
    const L = load();
    const rows = [];
    const today = new Date();
    for (let i = 0; i < 2000; i += 30) {
        const d = new Date(today); d.setDate(d.getDate() - i);
        const dd = String(d.getDate()).padStart(2, '0'), mm = String(d.getMonth() + 1).padStart(2, '0');
        rows.push({ date: `${dd}-${mm}-${d.getFullYear()}`, nav: String(100 / Math.pow(1.1, i / 365)) });
    }
    const r = vm.runInContext(`calculateMFReturns(${JSON.stringify(rows)})`, L);
    assert.ok(Math.abs(r.r1y - 10) < 1.5, `r1y ${r.r1y}`);
    assert.ok(Math.abs(r.r3y - 10) < 1.5, `r3y ${r.r3y}`);
    rows[0].nav = '0';
    assert.deepEqual({ ...vm.runInContext(`calculateMFReturns(${JSON.stringify(rows)})`, L) }, { r1y: 0, r3y: 0, r5y: 0 });
});

test('fund sector exposure uses whole words ("EQUITY" is not an IT fund)', () => {
    const L = load({
        portfolio: { A: { qty: 10 } },
        livePrices: { A: 100 },
        stockAnalysis: { A: { type: 'FUND', name: 'PARAG PARIKH FLEXI CAP FUND - EQUITY', returns: { r1y: 10, r3y: 10, r5y: 10 } } },
        portfolioAnalytics: {},
    });
    vm.runInContext('calculatePortfolioAggregates()', L);
    const sectors = vm.runInContext('portfolioAnalytics.risk.sectors.map(s => s[0])', L);
    assert.deepEqual([...sectors], ['DIVERSIFIED']);
});

test('no score means no conviction rather than a crash', () => {
    const L = load();
    assert.equal(vm.runInContext('calculateConviction(undefined, null)', L), null);
});

test('escaping helpers neutralise markup and quotes', () => {
    const L = load();
    assert.equal(vm.runInContext(`escapeHtml('<img src=x onerror=1>')`, L), '&lt;img src=x onerror=1&gt;');
    assert.equal(vm.runInContext(`escapeAttr("A'B")`, L), "A\\&#39;B");
});

test('score profiles describe the data and never give a trade instruction or price level', () => {
    const L = load();
    const advice = /\b(BUY|SELL|EXIT|AVOID|ADD|REDUCE|target|stop.?loss|entry)\b/i;
    const convictions = ['Strong', 'Moderate', 'Weak'];
    const trajectories = ['Improving', 'Flat', 'Deteriorating'];
    const timings = ['Early', 'Optimal', 'Late', 'Favourable', 'Unfavourable'];
    for (const c of convictions) for (const tr of trajectories) for (const ti of timings) for (const type of ['STOCK', 'FUND']) {
        const d = vm.runInContext(`calculateFinalDecision(${JSON.stringify(c)}, ${JSON.stringify(tr)}, ${JSON.stringify(ti)}, ${JSON.stringify(type)})`, L);
        assert.doesNotMatch(d.action + ' ' + d.summary, advice);
    }
    for (const score of [20, 50, 80]) for (const ti of ['Early', 'Optimal', 'Late', null]) {
        const text = vm.runInContext(`calculateScoreActionMapper(${score}, ${JSON.stringify(ti)})`, L);
        assert.doesNotMatch(text, advice);
    }
    assert.equal(vm.runInContext('typeof calculateMoreshwarLevels', L), 'undefined');
});
