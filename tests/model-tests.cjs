'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createContext, runInContext } = require('node:vm');

// Load the classroom script with an inert event-registration stub.
const context = createContext({
  document: { getElementById: () => ({ addEventListener() {} }) },
});
const appPath = join(__dirname, '..', 'app.js');
runInContext(readFileSync(appPath, 'utf8'), context, { filename: appPath });
const model = runInContext(`({ PATHS, OMENS, pathByKey, strategyByKey,
  shortPutPL, goldPL, expectedPL, worstCasePL, optimalStrategy })`, context);

let checks = 0;
function equal(actual, expected, message) {
  assert.deepEqual(actual, expected, message);
  checks++;
}

function close(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${message}: got ${actual}, expected ${expected}`);
  checks++;
}

const strategies = ['naked', 'static', 'dynamic'].map(model.strategyByKey);
equal(Array.from(model.PATHS, path => path.key), ['glut', 'steady', 'whipsaw'],
  'Omen probabilities follow Gold Glut, Steady Market, Whipsaw order');

const glut = model.pathByKey('glut');
close(model.shortPutPL(glut, 0), -10000, 'The short puts lose 10 coins per ounce in the first crash');
close(model.goldPL(-600, glut, 0), 9000, 'The initial short gold position gains 15 coins per ounce');

// Hand-calculated cumulative P/L from the quoted paths, in coins. On the glut,
// the puts cost 22,000 net. The dynamic hedge offsets 9,000 on the first drop
// and 11,400 on the final drop, for a net loss of 1,600.
const payoffCases = [
  // Path, put value at expiry, naked P/L, static P/L, dynamic P/L
  ['glut',    30, -22000, -4000, -1600],
  ['steady',   0,   8000,  6800,  6960],
  ['whipsaw',  0,   8000,  8000,  5150],
];
for (const [key, intrinsicValue, ...payoffs] of payoffCases) {
  const path = model.pathByKey(key);
  equal(path.P.at(-1), intrinsicValue, `${key}: put value at expiry`);
  for (const [index, strategy] of strategies.entries()) {
    close(strategy.totalPL(path), payoffs[index], `${key}: ${strategy.key} cumulative P/L`);
  }
}

// A move confined to t1–t2 isolates the t1 hedge. Short 700 oz gains 7,000
// during the 10-coin drop and the short puts lose 2,000.
const midPathDrop = {
  S: [100, 100, 90, 90, 90],
  P: [8, 8, 10, 10, 10],
  delta: [-0.60, -0.70, -0.80, -0.85, null],
};
close(model.strategyByKey('dynamic').totalPL(midPathDrop), 5000,
  'The dynamic hedge holds the delta set before the move');

// Weighted by the cards' stated odds. Crosscurrents gives the static hedge
// higher expected P/L than the dynamic hedge, even though its worst loss is larger.
const omenCases = [
  ['loom',  [-10000,  560, 1462]],
  ['calm',  [  2000, 4880, 4886]],
  ['cross', [ -1000, 4160, 3487]],
];

function checkWorstCases(omen, scenario, worstCases, winner, winningWorst) {
  for (const [index, strategy] of strategies.entries()) {
    close(model.worstCasePL(strategy, omen), worstCases[index], `${scenario}: ${strategy.key} worst-case P/L`);
  }
  const optimal = model.optimalStrategy(omen);
  equal(optimal.key, winner, `${scenario}: strategy with the best worst case`);
  close(optimal.worst, winningWorst, `${scenario}: winning worst-case P/L`);
}

for (const [key, expected] of omenCases) {
  const omen = model.OMENS.find(card => card.key === key);
  for (const [index, strategy] of strategies.entries()) {
    close(model.expectedPL(strategy, omen), expected[index], `${key}: ${strategy.key} expected P/L`);
  }
  checkWorstCases(omen, key, [-22000, -4000, -1600], 'dynamic', -1600);
}

checkWorstCases({ probs: [0, 0.5, 0.5] }, 'Zero chance of a glut', [8000, 6800, 5150], 'naked', 8000);

// The optional drill asks for the short-put P/L and the cumulative hedged P/L
// on the Gold Glut path, so its on-screen text must quote every gold price and
// put value that path uses (issue #4). Values come from the app's own path data.
const pageHTML = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const drillMatch = pageHTML.match(/<details class="math-drill" id="mathDrill">([\s\S]*?)<\/details>/);
assert.ok(drillMatch, 'index.html contains the math drill');
const drillText = drillMatch[1]
  .replace(/<[^>]+>/g, '')
  .replace(/&minus;/g, '-')
  .replace(/&[a-z]+;/g, ' ')
  .replace(/\s+/g, ' ');
const stageList = values => values.map((value, i) => `t${i} ${value}`).join(', ');
equal(drillText.includes(`gold price S: ${stageList(glut.S)}`), true,
  'The drill shows the gold price at every stage of the Gold Glut path');
equal(drillText.includes(`Put value P per ounce: ${stageList(glut.P)}`), true,
  'The drill shows the put value at every stage of the Gold Glut path');
const extra = runInContext(`({ CONFIG, STRATEGIES, parseNumberInput, isClose,
  checkDrill, selectLesson, LESSON_LIBRARY })`, context);

// The static hedge is sized once at N x |delta_t0| = 1,000 x 0.60.
equal(extra.CONFIG.staticHedge, 600, 'Static hedge sells N x |delta at t0| ounces');
for (const path of model.PATHS) {
  equal(path.P.at(-1), Math.max(extra.CONFIG.K - path.S.at(-1), 0),
    `${path.key}: expiry put value is intrinsic max(K - S, 0)`);
  equal(path.delta.at(-1), null, `${path.key}: no hedge target is set at expiry`);
}

// Dynamic hedge on the Glut, interval by interval, worked by hand:
//   t0-t1: -600 oz x (85 - 100) = +9,000 gold; 1,000 x (8 - 18) = -10,000 puts.
//   t1-t2: -780 oz x 0 = 0;                    1,000 x (18 - 22) = -4,000.
//   t2-t3: -800 oz x 0 = 0;                    1,000 x (22 - 17) = +5,000.
//   t3-t4: -760 oz x (70 - 85) = +11,400;      1,000 x (17 - 30) = -13,000.
const glutTargets = [-600, -780, -800, -760];
const glutIntervals = [-1000, -4000, 5000, -1600];
for (let i = 0; i < 4; i++) {
  close(extra.CONFIG.N * glut.delta[i], glutTargets[i], `Glut: dynamic target at t${i}`);
  close(model.goldPL(glutTargets[i], glut, i) + model.shortPutPL(glut, i), glutIntervals[i],
    `Glut: dynamic hedge P/L over interval ${i + 1}`);
}

// Static hedge on the whipsaw: the gold leg nets to zero (+9,000 then -9,000)
// and the short puts keep the full 8,000 premium.
let staticGold = 0;
const whipsaw = model.pathByKey('whipsaw');
for (let i = 0; i < 4; i++) staticGold += model.goldPL(-600, whipsaw, i);
close(staticGold, 0, 'Whipsaw: the static gold leg round-trips to zero');

// Drill input parsing accepts commas, spaces and a typographic minus sign.
const parseCases = [
  ['1,000', 1000], [' -600 ', -600], ['\u2212780', -780], ['\u2212 10,000', -10000], ['9000', 9000],
];
for (const [input, expected] of parseCases) {
  equal(extra.parseNumberInput(input), expected, `Drill parses ${JSON.stringify(input)}`);
}
for (const input of ['', '   ', 'abc', undefined, 600]) {
  equal(Number.isNaN(extra.parseNumberInput(input)), true, `Drill rejects ${JSON.stringify(input)}`);
}
equal(extra.isClose(100.5, 100), true, 'Drill accepts an answer exactly 0.5 off');
equal(extra.isClose(99.4, 100), false, 'Drill rejects an answer more than 0.5 off');
equal(extra.isClose(NaN, 0), false, 'Drill rejects a blank answer');
equal(extra.isClose(Infinity, Infinity), false, 'Drill rejects a non-finite answer');

// Run the drill check against a stub page.
function stubPage(values) {
  const elements = {};
  const element = id => elements[id] ??= {
    value: values[id] ?? '', textContent: '', innerHTML: '', classes: new Set(),
    classList: {
      add(name) { elements[id].classes.add(name); },
      remove(...names) { names.forEach(name => elements[id].classes.delete(name)); },
    },
  };
  context.document.getElementById = element;
  return element;
}

const handAnswers = {
  'd-t0': '-600', 'd-t1': '\u2212780', 'd-t2': '-800', 'd-t3': '-760',
  'd-gold1': '9,000', 'd-put1': '-10,000', 'd-cum': '-1600',
};
let page = stubPage(handAnswers);
extra.checkDrill();
for (const id of Object.keys(handAnswers)) {
  equal(page(`${id}-r`).classes.has('ok'), true, `Drill marks the hand-worked ${id} answer correct`);
}
equal(page('drillFeedback').innerHTML.includes('feedback-good'), true, 'All-correct drill shows the success feedback');

// Common sign errors: treating the hedge gain and the put loss as the other way round.
page = stubPage({ ...handAnswers, 'd-gold1': '-9000', 'd-put1': '10000' });
extra.checkDrill();
equal(page('d-gold1-r').classes.has('bad'), true, 'Drill flags a sign error on the gold leg');
equal(page('d-gold1-r').textContent.startsWith('Expected +9,000.'), true, 'Drill states the expected gold-leg P/L');
equal(page('d-put1-r').classes.has('bad'), true, 'Drill flags a sign error on the short-put leg');
equal(page('d-t0-r').classes.has('ok'), true, 'Drill still credits the correct answers');
equal(page('drillFeedback').innerHTML.includes('feedback-partial'), true, 'Drill with errors shows the partial feedback');

page = stubPage({});
extra.checkDrill();
equal(page('d-cum-r').classes.has('bad'), true, 'An empty drill is not marked correct');
context.document.getElementById = () => ({ addEventListener() {} });

// Debrief lesson chosen for each kind of run, built the way the reveal builds it.
function lessonFor(strategyKey, omen, pathKey) {
  const chosen = model.strategyByKey(strategyKey);
  const path = model.pathByKey(pathKey);
  const opt = model.optimalStrategy(omen);
  const myPL = chosen.totalPL(path);
  const ctx = { chosen, o: omen, myPL, path, opt,
    decisionGood: strategyKey === opt.key, outcomeGood: myPL >= 0 };
  const key = extra.selectLesson(ctx);
  return { key, lesson: extra.LESSON_LIBRARY[key](ctx) };
}

const loom = model.OMENS.find(card => card.key === 'loom');
const noGlut = { probs: [0, 0.5, 0.5] };
const lessonCases = [
  // Strategy, omen, realized path, lesson
  ['dynamic', loom, 'whipsaw', 'gammaWhipsaw'],      // +5,150 trails static +8,000
  ['dynamic', loom, 'glut', 'paidInSafety'],         // lowest risk, but -1,600
  ['naked', loom, 'glut', 'tailYouLeftOpen'],        // risky and -22,000
  ['static', loom, 'glut', 'tailYouLeftOpen'],       // risky and -4,000
  ['naked', loom, 'steady', 'luckFlattersRisk'],     // risky but +8,000
  ['dynamic', loom, 'steady', 'overHedgedCalm'],     // lowest risk and +6,960
  ['naked', noGlut, 'whipsaw', 'defensibleAndKind'], // lowest risk without a glut, +8,000
];
for (const [strategyKey, omen, pathKey, expected] of lessonCases) {
  equal(lessonFor(strategyKey, omen, pathKey).key, expected, `${strategyKey} on ${pathKey}: debrief lesson`);
}

const whipsawLesson = lessonFor('dynamic', loom, 'whipsaw').lesson.body;
equal(whipsawLesson.includes('+5,150') && whipsawLesson.includes('+8,000'), true,
  'Gamma lesson quotes the dynamic and static whipsaw results');
const safetyLesson = lessonFor('dynamic', loom, 'glut').lesson.body;
equal(safetyLesson.includes('\u22121,600') && safetyLesson.includes('\u221222,000'), true,
  'Safety lesson quotes the hedged and naked glut losses');

// Interval-by-interval comparison under the reveal (issue #2).
const compare = runInContext(`({ compareHedges, explainDecisiveInterval, hedgeComparisonHTML })`, context);

// Whipsaw, static against dynamic, from the figures in the issue: gold rebounds
// 85 to 100 in t2-t3 with the static hedge short 600 oz and the dynamic 790 oz.
const whip = compare.compareHedges('static', whipsaw);
equal([whip.chosen.key, whip.other.key], ['static', 'dynamic'], 'Static is compared with dynamic');
const rebound = whip.rows[2];
equal([rebound.from, rebound.to, rebound.delta], [85, 100, -0.79], 'Whipsaw t2-t3: price move and opening delta');
close(rebound.put, 14000, 'Whipsaw t2-t3: both hedges earn 14,000 on the puts');
close(rebound.mine.pos, -600, 'Whipsaw t2-t3: static gold position');
close(rebound.other.pos, -790, 'Whipsaw t2-t3: dynamic gold position');
close(rebound.mine.gold, -9000, 'Whipsaw t2-t3: static gold P/L');
close(rebound.other.gold, -11850, 'Whipsaw t2-t3: dynamic gold P/L');
close(rebound.mine.net, 5000, 'Whipsaw t2-t3: static interval net');
close(rebound.other.net, 2150, 'Whipsaw t2-t3: dynamic interval net');
close(whip.totals.mine.net, 8000, 'Whipsaw: static final P/L');
close(whip.totals.other.net, 5150, 'Whipsaw: dynamic final P/L');
equal(whip.decisive === rebound, true, 'Whipsaw: t2-t3 is the decisive interval');
for (const i of [0, 1, 3]) close(whip.rows[i].gap, 0, `Whipsaw: no static-dynamic gap in interval ${i + 1}`);

// Gold Glut: the larger dynamic short saves 2,400 during the final fall.
const glutGap = compare.compareHedges('dynamic', glut);
equal([glutGap.chosen.key, glutGap.other.key], ['dynamic', 'static'], 'Dynamic is compared with static');
equal(glutGap.decisive.label, 't3 → t4', 'Glut: the final fall is decisive');
close(glutGap.decisive.gap, 2400, 'Glut: the dynamic hedge saves 2,400 in the final fall');

// Decisive interval for every choice and market: label, gap there, total gap.
const decisiveCases = [
  ['naked',   'glut',    't3 → t4', -11400, -20400],
  ['naked',   'steady',  't2 → t3',   1040,   1040],
  ['naked',   'whipsaw', 't2 → t3',  11850,   2850],
  ['static',  'glut',    't3 → t4',  -2400,  -2400],
  ['static',  'steady',  't2 → t3',   -160,   -160],
  ['static',  'whipsaw', 't2 → t3',   2850,   2850],
  ['dynamic', 'glut',    't3 → t4',   2400,   2400],
  ['dynamic', 'steady',  't2 → t3',    160,    160],
  ['dynamic', 'whipsaw', 't2 → t3',  -2850,  -2850],
];
for (const [chosenKey, pathKey, label, gap, totalGap] of decisiveCases) {
  const path = model.pathByKey(pathKey);
  const result = compare.compareHedges(chosenKey, path);
  const name = `${chosenKey} on ${pathKey}`;
  equal(result.decisive.label, label, `${name}: decisive interval`);
  close(result.decisive.gap, gap, `${name}: gap in the decisive interval`);
  close(result.totals.gap, totalGap, `${name}: gap in final P/L`);
  close(result.totals.mine.net, result.chosen.totalPL(path), `${name}: total matches the payoff matrix`);
  close(result.totals.other.net, result.other.totalPL(path), `${name}: comparison total matches the payoff matrix`);
}

const whipText = compare.explainDecisiveInterval(whip);
equal(['t2 → t3', 'rose from 85 to 100', '−0.79', 'short 600 oz', 'short 790 oz', '190 oz more',
  'cost it 2,850 coins', 'entire 2,850-coin difference'].every(text => whipText.includes(text)), true,
'Whipsaw explanation quotes the figures behind the gap');
const nakedText = compare.explainDecisiveInterval(compare.compareHedges('naked', whipsaw));
equal(['holding no gold', '+11,850 here', '−9,000 across', '+2,850 in final'].every(text => nakedText.includes(text)), true,
  'Naked explanation accounts for the offsetting intervals');

// The decisive interval must stay behind its own disclosure, and both start closed.
const compareHTML = compare.hedgeComparisonHTML('static', whipsaw);
equal(compareHTML.split('<details').length - 1, 2, 'Comparison has an outer and an inner disclosure');
equal(/<details[^>]*\sopen/.test(compareHTML), false, 'Both disclosures start collapsed');
equal(compareHTML.indexOf('made the largest difference') > compareHTML.indexOf('hedge-compare__answer'), true,
  'The decisive interval is named only inside the inner disclosure');

console.log(`${checks} hedge model checks passed.`);
