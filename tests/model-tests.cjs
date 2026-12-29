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

// Move only the expiry price by one coin either way, keeping the t3 hedge.
// Below 100 a one-coin rise gains 1,000 on the short puts. Above 100 they expire
// worthless. At 100 only the down move costs the desk 1,000. The dynamic
// shorts are 760, 300 and 450 oz, even on paths with no original final move.
for (const [key, downPut, upPut, downPL, upPL] of [
  // Expiry put quotes at S − 1 and S + 1, then P/L changes for naked, static, dynamic.
  ['glut',    31, 29, [-1000, -400, -240], [1000, 400, 240]],
  ['steady',   0,  0, [    0,  600,  300], [   0, -600, -300]],
  ['whipsaw',  1,  0, [-1000, -400, -550], [   0, -600, -450]],
]) {
  const path = model.pathByKey(key);
  for (const [move, put, changes] of [[-1, downPut, downPL], [1, upPut, upPL]]) {
    const shifted = { ...path, S: path.S.slice(), P: path.P.slice() };
    shifted.S[4] += move;
    shifted.P[4] = put;
    for (const [index, strategy] of strategies.entries()) {
      close(strategy.totalPL(shifted) - strategy.totalPL(path), changes[index],
        `${key}: ${strategy.key} P/L change when gold expires at ${shifted.S[4]}`);
    }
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

// Read the page as a student does: the words without the markup, and tables a row at a time, with
// brackets around the column highlighted as the market that occurred.
const symbols = {
  '&minus;': '−', '&times;': '×', '&mdash;': '—', '&larr;': '←', '&rarr;': '→',
  '&ldquo;': '“', '&rdquo;': '”', '&#9733;': '★',
};
function words(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/&#?\w+;/g, code => symbols[code] ?? code).replace(/\s+/g, ' ').trim();
}
function rows(html) {
  return html.match(/<tr[\s\S]*?<\/tr>/g).map(row => row.match(/<t[hd][\s\S]*?<\/t[hd]>/g)
    .map(cell => (cell.includes('col-realized') ? `[${words(cell)}]` : words(cell))).join(' | '));
}
// The figures, hedges and markets a passage names, in order. The prose between them is skipped, so
// rewording it breaks nothing here, but a wrong figure does.
function facts(html) {
  return (words(html).match(
    /[+−]\d+(,\d{3})*(\.\d)?|\d+%|above|below|Naked|Static hedge|Dynamic hedge|Gold Glut|Steady Market|Whipsaw/g,
  ) ?? []).join(' ');
}

// The larger short gains when gold falls (160 oz x 15 coins) and loses when it rises (80 oz x 2).
for (const [hedge, path, sentence] of [
  ['static', glut, 'The dynamic hedge was short 160 oz more, which earned it 2,400 coins'],
  ['dynamic', model.pathByKey('steady'), 'The static hedge was short 80 oz more, which cost it 160 coins'],
]) equal(words(compare.explainDecisiveInterval(compare.compareHedges(hedge, path))).includes(sentence), true, sentence);

// The three markets share today's prices, because the student hedges before knowing which one will
// come. With no interest, a put is worth at least what exercising it now would pay and at most the
// strike, and its delta lies between −1 and 0.
for (const { key, S, P, delta } of model.PATHS) {
  equal([S[0], P[0], delta[0]], [100, 8, -0.6], `${key}: starts from today's gold price, put value and delta`);
  equal(P.every((value, i) => value >= Math.max(100 - S[i], 0) && value <= 100), true,
    `${key}: no put value allows an arbitrage`);
  equal(delta.slice(0, 4).every(value => value >= -1 && value <= 0), true, `${key}: put deltas lie between −1 and 0`);
}
// index.html writes these terms out as text, so they must match the model.
const { N, K, S0, P0, staticHedge } = extra.CONFIG;
equal(N, 10 * 100, 'Exposure is 10 contracts of 100 ounces');
const ounces = N.toLocaleString('en-US');
const deltas = Array.from(glut.delta.slice(0, 4), delta => `−${Math.abs(delta).toFixed(2)}`);
for (const quote of [
  `short ${ounces} ounces of gold puts (10 contracts × 100 ounces), struck at K = ${K} royal coins`,
  `Put option contracts sold 10 Contract size 100 ounces of gold Total option exposure N ${ounces} ounces ` +
    `Strike price K ${K} royal coins / ounce Starting gold price S ${S0} Starting put value P ${P0}`,
  `(short ${staticHedge} oz)`, `sell ${staticHedge} oz once`, `Put deltas: ${stageList(deltas)}`,
  `gold falls ${glut.S[0]} → ${glut.S[1]} (and holds) → ${glut.S[4]} at expiration`,
]) equal(words(pageHTML).includes(quote), true, `The page says "${quote}"`);

// The rest of the file plays whole rounds through the page's own buttons. The stand-in page has the
// ids, radio buttons and hidden sections of index.html, so a button that is never wired up, or a
// step that never opens, fails here as it would in class.
function openPage() {
  const elements = {};
  const page = {
    $: id => elements[id] ?? null,
    click: id => elements[id].handlers.click(),
    type(id, text) { elements[id].value = text; elements[id].handlers.input(); },
    radios: Array.from(pageHTML.matchAll(/name="strategy" value="(\w+)"/g), ([, value]) => ({ value, checked: false })),
    window: { getSelection: () => ({ removeAllRanges() {}, addRange(range) { page.selected = range.node; } }) },
    navigator: {},
  };
  function fakeElement(id, hidden) {
    const classList = new Set(hidden ? ['hidden'] : []);
    classList.contains = classList.has;
    classList.remove = (...names) => names.forEach(name => classList.delete(name));
    const parts = {};
    let markup = '';
    return {
      value: '', textContent: '', style: {}, handlers: {}, classList,
      addEventListener(type, handler) { this.handlers[type] = handler; },
      focus() { page.focused = id; },
      scrollIntoView() { page.scrolledTo = id; },
      querySelector: selector => parts[selector] ??= fakeElement(),
      get innerHTML() { return markup; },
      set innerHTML(html) { markup = html; addElements(html); },
    };
  }
  function addElements(html) {
    for (const [tag, id] of html.matchAll(/<[^>]* id="([^"]+)"[^>]*>/g)) {
      elements[id] = fakeElement(id, /class="[^"]*\bhidden\b/.test(tag));
    }
  }
  addElements(pageHTML);
  const app = createContext({
    window: page.window,
    navigator: page.navigator,
    document: {
      getElementById: page.$,
      querySelector: selector => (selector === 'input[name="strategy"]:checked'
        && page.radios.find(radio => radio.checked)) || null,
      createRange: () => ({ selectNodeContents(node) { this.node = node; } }),
    },
  });
  runInContext(readFileSync(appPath, 'utf8'), app, { filename: appPath });
  runInContext('Math', app).random = () => page.random;
  return page;
}

// Hand-worked results as the page writes them, for Gold Glut, Steady Market and Whipsaw in turn.
// Every hedge does worst on the Glut, so results[0] is its worst case. Regret is the best P/L on
// that market minus the hedge's own.
const markets = ['Gold Glut', 'Steady Market', 'Whipsaw'];
const shortNames = ['Glut', 'Steady', 'Whipsaw'];
const hedges = {
  naked: { label: 'Naked', results: ['−22,000', '+8,000', '+8,000'], regret: ['+20,400', '0', '0'] },
  static: { label: 'Static hedge', results: ['−4,000', '+6,800', '+8,000'], regret: ['+2,400', '+1,200', '0'] },
  dynamic: { label: 'Dynamic hedge', results: ['−1,600', '+6,960', '+5,150'], regret: ['0', '+1,040', '+2,850'] },
};
// Under each omen: a hedge's expected P/L, then its luck on each market, which is the P/L there minus
// the expected P/L. On The Glut Looms the naked book expects 60% of −22,000 plus 40% of +8,000, or
// −10,000. Weighted by the omen's odds, the three figures for luck average to zero.
const omens = {
  loom: {
    title: 'The Glut Looms', odds: [60, 20, 20],
    naked: ['−10,000.0', '−12,000', '+18,000', '+18,000'],
    static: ['+560.0', '−4,560', '+6,240', '+7,440'],
    dynamic: ['+1,462.0', '−3,062', '+5,498', '+3,688'],
  },
  calm: {
    title: 'Calm Before the Mint', odds: [20, 60, 20],
    naked: ['+2,000.0', '−24,000', '+6,000', '+6,000'],
    static: ['+4,880.0', '−8,880', '+1,920', '+3,120'],
    dynamic: ['+4,886.0', '−6,486', '+2,074', '+264'],
  },
  cross: {
    title: 'Crosscurrents', odds: [30, 20, 50],
    naked: ['−1,000.0', '−21,000', '+9,000', '+9,000'],
    static: ['+4,160.0', '−8,160', '+2,640', '+3,840'],
    dynamic: ['+3,487.0', '−5,087', '+3,473', '+1,663'],
  },
};
// What the reveal says about each hedge on each market: the outcome verdict and its figures (P/L,
// best hedge, regret), then the debrief lesson and its figures. ODDS is the omen's odds of a glut.
const debriefs = {
  naked: [
    ['A loss this time.', 'Naked −22,000 Dynamic hedge −1,600 Gold Glut +20,400',
      'The tail you left open is the one that hit', 'Naked −22,000 Gold Glut Dynamic hedge −1,600'],
    ['Best outcome on this path.', 'Naked +8,000 Steady Market',
      'Good outcomes flatter risky decisions', '+8,000 −22,000 −1,600 Dynamic hedge Gold Glut ODDS'],
    ['Best outcome on this path.', 'Naked +8,000 Whipsaw',
      'Good outcomes flatter risky decisions', '+8,000 −22,000 −1,600 Dynamic hedge Gold Glut ODDS'],
  ],
  static: [
    ['A loss this time.', 'Static hedge −4,000 Dynamic hedge −1,600 Gold Glut +2,400',
      'The tail you left open is the one that hit', 'Static hedge −4,000 Gold Glut Dynamic hedge −1,600'],
    ['Profitable, but not the best.', 'Static hedge +6,800 Naked +8,000 Steady Market +1,200',
      'Good outcomes flatter risky decisions', '+6,800 −4,000 −1,600 Dynamic hedge Gold Glut ODDS'],
    ['Best outcome on this path.', 'Static hedge +8,000 Whipsaw',
      'Good outcomes flatter risky decisions', '+8,000 −4,000 −1,600 Dynamic hedge Gold Glut ODDS'],
  ],
  dynamic: [
    ['Best outcome on this path.', 'Dynamic hedge −1,600 Gold Glut',
      'You were paid in safety, not in coins', 'Dynamic hedge −1,600 −1,600 −22,000 Gold Glut −22,000 −1,600'],
    ['Profitable, but not the best.', 'Dynamic hedge +6,960 Naked +8,000 Steady Market +1,040',
      'Insurance you didn\'t end up needing', '+8,000 Dynamic hedge Gold Glut −22,000'],
    ['Profitable, but not the best.', 'Dynamic hedge +5,150 Naked Static hedge +8,000 Whipsaw +2,850',
      'Gamma is not free — even when you hedge correctly', '+5,150 +8,000'],
  ],
};

// The interval comparison for the static hedge, worked by hand and laid out like the page: interval,
// gold price, put delta and short-put P/L, then the static hedge's gold held, gold P/L and net P/L,
// then the dynamic hedge's. The puts earn 1,000 times the fall in their value, gold earns the ounces
// held times the price change, and net is the two together. The cash from the dynamic hedge's trades
// gives the same totals. On the Glut it sells 600 oz at 100, 180 at 85 and 20 at 85, then buys back
// 40 at 85 and 760 at 70, which leaves +20,400.
const intervalHeadings = 'Gold held (oz) | Gold P/L | Net P/L | Gold held (oz) | Gold P/L | Net P/L';
const intervals = [
  [ // Gold Glut
    't0 → t1 | 100 → 85 | −0.60 | −10,000 | −600 | +9,000 | −1,000 | −600 | +9,000 | −1,000',
    't1 → t2 | 85 → 85 | −0.78 | −4,000 | −600 | 0 | −4,000 | −780 | 0 | −4,000',
    't2 → t3 | 85 → 85 | −0.80 | +5,000 | −600 | 0 | +5,000 | −800 | 0 | +5,000',
    't3 → t4 | 85 → 70 | −0.76 | −13,000 | −600 | +9,000 | −4,000 | −760 | +11,400 | −1,600',
    'Total |  |  | −22,000 |  | +18,000 | −4,000 |  | +20,400 | −1,600',
  ],
  [ // Steady Market
    't0 → t1 | 100 → 100 | −0.60 | +1,000 | −600 | 0 | +1,000 | −600 | 0 | +1,000',
    't1 → t2 | 100 → 100 | −0.55 | +1,000 | −600 | 0 | +1,000 | −550 | 0 | +1,000',
    't2 → t3 | 100 → 102 | −0.52 | +3,000 | −600 | −1,200 | +1,800 | −520 | −1,040 | +1,960',
    't3 → t4 | 102 → 102 | −0.30 | +3,000 | −600 | 0 | +3,000 | −300 | 0 | +3,000',
    'Total |  |  | +8,000 |  | −1,200 | +6,800 |  | −1,040 | +6,960',
  ],
  [ // Whipsaw
    't0 → t1 | 100 → 85 | −0.60 | −10,000 | −600 | +9,000 | −1,000 | −600 | +9,000 | −1,000',
    't1 → t2 | 85 → 85 | −0.78 | −2,000 | −600 | 0 | −2,000 | −780 | 0 | −2,000',
    't2 → t3 | 85 → 100 | −0.79 | +14,000 | −600 | −9,000 | +5,000 | −790 | −11,850 | +2,150',
    't3 → t4 | 100 → 100 | −0.45 | +6,000 | −600 | 0 | +6,000 | −450 | 0 | +6,000',
    'Total |  |  | +8,000 |  | 0 | +8,000 |  | −2,850 | +5,150',
  ],
];

// The strategy table and the submitted summary for a round.
function strategyRows(omen, chosen, occurred) {
  const mark = (cell, i) => (i === occurred ? `[${cell}]` : cell);
  return [
    ['Strategy', ...omens[omen].odds.map((share, i) => mark(`${shortNames[i]} ${share}%`, i)), 'Worst case', 'E[P/L]'],
    ...Object.entries(hedges).map(([key, { label, results }]) => [
      label + (key === chosen ? ' ← you' : '') + (key === 'dynamic' ? ' ★ lowest risk' : ''),
      ...results.map(mark), results[0], omens[omen][key][0],
    ]),
  ].map(row => row.join(' | '));
}
function runSummary(number, omen, hedge, market, reasoning) {
  const { label, results, regret } = hedges[hedge];
  const [expected, ...luck] = omens[omen][hedge];
  return `Run ${number} - Omen: ${omens[omen].title}
  Hedge I chose: ${label}
  My reasoning: ${reasoning}
  Lowest-risk strategy: Dynamic hedge (worst case −1,600)
  Realized market: ${markets[market]}
  Strategy results:
${Object.entries(hedges).map(([key, each]) =>
    `    ${each.label}: realized ${each.results[market]} | worst ${each.results[0]} | E ${omens[omen][key][0]}`).join('\n')}
  P/L from my choice: ${results[market]} (regret vs best this market: ${regret[market]})
  My strategy's E[P/L]: ${expected} | luck (realized - E): ${luck[market]}
  Risk-minimizing decision (chose lowest worst case)? ${hedge === 'dynamic' ? 'Yes' : 'No'}
  Profitable outcome this market? ${results[market].startsWith('+') ? 'Yes' : 'No'}
  Lesson: "${debriefs[hedge][market][2]}"`;
}

// Play a round. page.random is what Math.random() gives the page.
function drawOmen(page, omen) {
  page.random = (Object.keys(omens).indexOf(omen) + 0.5) / 3;
  page.click(page.$('revealActions').classList.contains('hidden') ? 'drawBtn' : 'replayBtn');
}
function select(page, hedge, reasoning = '') {
  for (const radio of page.radios) radio.checked = radio.value === hedge;
  page.$('justification').value = reasoning;
}
function chooseAndReveal(page, hedge, marketDraw, reasoning) {
  page.click('toStrategies');
  page.click('toChoice');
  select(page, hedge, reasoning);
  page.click('submitChoice');
  page.click('toReveal');
  page.random = marketDraw;
  page.click('revealBtn');
}
const strategyTable = table => rows(table.querySelector('thead').innerHTML + table.querySelector('tbody').innerHTML);
const marketShown = page => facts(page.$('revealResult').innerHTML.split('</p>')[0]);

// Random numbers spread evenly over their range deal the omens equally often, and the markets as
// often as the omen card says.
const dealing = openPage();
const omensDealt = {};
for (let i = 0; i < 300; i++) {
  dealing.random = (i + 0.5) / 300;
  dealing.click('drawBtn');
  const title = words(dealing.$('omenCard').innerHTML.match(/<p class="prophecy-title">.*?<\/p>/)[0]);
  omensDealt[title] = (omensDealt[title] ?? 0) + 1;
}
equal(omensDealt, { 'The Glut Looms': 100, 'Calm Before the Mint': 100, Crosscurrents: 100 }, 'Omens are equally likely');
for (const [omen, { title, odds }] of Object.entries(omens)) {
  drawOmen(dealing, omen);
  equal(rows(dealing.$('omenCard').innerHTML).slice(1), markets.map((market, i) => `${market} | ${odds[i]}%`),
    `${title}: odds on the card`);
  equal(strategyTable(dealing.$('strategyTable')), strategyRows(omen), `${title}: strategy table before choosing`);
  equal(facts(dealing.$('strategyNote').innerHTML).startsWith('Dynamic hedge −1,600 −22,000'), true,
    `${title}: worst cases in the note`);
  const marketsDealt = [0, 0, 0];
  for (let i = 0; i < 100; i++) {
    drawOmen(dealing, omen);
    chooseAndReveal(dealing, 'dynamic', (i + 0.5) / 100);
    marketsDealt[markets.indexOf(marketShown(dealing))] += 1;
  }
  equal(marketsDealt, odds, `${title}: markets are drawn with the odds on the card`);
}

// Charts are read back from their drawing, starting with the name that screen readers announce. Every
// position must be a number inside the frame, or that part of the chart goes missing.
function readCharts(html, name) {
  return html.match(/<svg[\s\S]*?<\/figure>/g).map(svg => {
    const [, width, height, spoken] = svg.match(/viewBox="0 0 (\d+) (\d+)" role="img" aria-label="(.*?)"/);
    const inside = ([, axis, value]) => Number(value) >= 0 && Number(value) <= Number(axis === 'x' ? width : height);
    equal(Array.from(svg.matchAll(/ c?([xy])[12]?="([^"]*)"/g)).every(inside), true, `${name}: all inside the chart`);
    const heightOf = line => Number(svg.match(new RegExp(`y1="([\\d.]+)"[^>]*class="${line}"`))[1]);
    return { svg, heightOf, text: `${spoken}: ${words(svg)}` };
  });
}

// Gold prices are measured from the strike line at 100, with the Glut's fall to 70 as the scale.
const goldPrices = [[100, 85, 85, 85, 70], [100, 100, 100, 102, 102], [100, 85, 85, 100, 100]];
let pixelsPerCoin;
for (const [i, { svg, heightOf, text }] of readCharts(dealing.$('pricePaths').innerHTML, 'Price charts').entries()) {
  const points = svg.match(/<path d="M(.*?)"/)[1].split(' L').map(point => point.split(',').map(Number));
  const [first, last] = [points[0], points[4]];
  const strike = heightOf('diag-zero');
  pixelsPerCoin ??= (last[1] - strike) / 30;
  equal(points.map(([, y]) => Math.round(100 - (y - strike) / pixelsPerCoin)), goldPrices[i],
    `${markets[i]} price chart: prices plotted`);
  equal(points.map(([x]) => Math.round(4 * (x - first[0]) / (last[0] - first[0]))), [0, 1, 2, 3, 4],
    `${markets[i]} price chart: stages evenly spaced`);
  const labels = `K=100 ${goldPrices[i].slice(1).join(' ')} t0 t1 t2 t3 t4 stage`;
  equal(text, `Gold price path for ${markets[i]}: ${labels} ${markets[i]}`, `${markets[i]} price chart: name and labels`);
}

// The reveal sets the student's hedge beside the lowest-risk one, or beside the naked book if they
// chose the lowest risk. The page says a bar's width is the probability, its height is the P/L, the
// dashed line is the expected P/L, and both charts share one scale. Positions are drawn to a tenth of
// a pixel, or about 30 coins, so a bar may measure up to 45 coins out.
function checkCharts(html, omen, hedge, market, round) {
  const { title, odds } = omens[omen];
  const pair = [[hedge, 'Your hedge'], hedge === 'dynamic' ? ['naked', 'Naked book'] : ['dynamic', 'Lowest risk']];
  const bar = /x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" class="dist-bar-(.*?)"/g;
  const charts = readCharts(html, round).map(chart => ({
    ...chart,
    bars: Array.from(chart.svg.matchAll(bar), ([, left, top, width, height, look]) =>
      ({ left: Number(left), top: Number(top), width: Number(width), height: Number(height), look })),
  }));
  const coins = text => Number(text.replace('−', '-').replace(/[+,]/g, ''));
  const largest = Math.max(...pair.flatMap(([key]) => hedges[key].results.map(text => Math.abs(coins(text)))));
  const coinsPerPixel = largest / Math.max(...charts.flatMap(({ bars }) => bars.map(({ height }) => height)));
  const measures = (pixels, text) => Math.abs(pixels * coinsPerPixel - coins(text)) < 45;
  for (const [i, [key, role]] of pair.entries()) {
    const { label, results } = hedges[key];
    const { text, bars, heightOf } = charts[i];
    const name = `${round}, ${role} chart`;
    const zero = heightOf('dist-zero');
    const total = bars.reduce((sum, { width }) => sum + width, 0);
    const labels = results.map((result, j) => `${result} ${shortNames[j]} ${odds[j]}%`).join(' ');
    equal(text, `P/L distribution for ${label} under ${title}: ${labels} E ${omens[omen][key][0]} ${role}: ${label}`,
      `${name}: name and labels`);
    equal(bars.map(({ width }) => Math.round(100 * width / total)), odds, `${name}: bar widths`);
    equal(bars.every(({ left }, j) => j === 0 || left > bars[j - 1].left + bars[j - 1].width), true,
      `${name}: bars side by side`);
    equal(bars.map(({ look }) => look), results.map((result, j) =>
      (result.startsWith('+') ? 'pos' : 'neg') + (j === market ? ' dist-bar-realized' : '')), `${name}: colors and outline`);
    // A gain stands on the zero line and a loss hangs from it.
    equal(bars.every(({ top, height }, j) => (results[j].startsWith('+')
      ? Math.abs(top + height - zero) < 0.2 && measures(height, results[j])
      : Math.abs(top - zero) < 0.2 && measures(-height, results[j]))), true, `${name}: bar heights`);
    equal(measures(zero - heightOf('dist-ev'), omens[omen][key][0]), true, `${name}: expected P/L line`);
  }
}

// Every hedge on every market under every omen, all on one page. The dynamic hedge is the lowest risk
// each time. The random number is the middle of the market's share of the odds.
const rounds = openPage();
let played = 0;
for (const [omen, { title, odds, ...forecasts }] of Object.entries(omens)) {
  for (const [hedge, { label, results }] of Object.entries(hedges)) {
    for (const [market, occurred] of markets.entries()) {
      const name = `${title}, ${label}, ${occurred}`;
      const middle = odds.slice(0, market).reduce((sum, share) => sum + share, odds[market] / 2) / 100;
      drawOmen(rounds, omen);
      chooseAndReveal(rounds, hedge, middle, name);
      rounds.click('toReflect');
      played += 1;

      const risk = hedge === 'dynamic' ? 'Dynamic hedge −1,600' : `${label} ${results[0]} Dynamic hedge −1,600`;
      const choice = rounds.$('choiceFeedback').innerHTML;
      equal(facts(choice), risk, `${name}: worst cases after choosing`);
      equal(choice.includes('feedback-good'), hedge === 'dynamic', `${name}: only the lowest-risk choice is praised`);
      equal(strategyTable(rounds.$('strategyTable')), strategyRows(omen, hedge), `${name}: strategy table after choosing`);

      const html = rounds.$('revealResult').innerHTML;
      const gained = results[market].startsWith('+');
      equal(facts(html.split('<h3>')[0]), `${occurred} ${label} ${results[market]}`, `${name}: market and P/L`);
      equal(html.includes(`payoff-${gained ? 'loss' : 'highlight'}`), false, `${name}: gains are green and losses are red`);
      equal(strategyTable(rounds.$('revealMatrix')), strategyRows(omen, hedge, market),
        `${name}: strategy table after the reveal`);
      checkCharts(html, omen, hedge, market, name);

      const [decision, outcome, chance] = html.match(/<div class="verdict-axis">.*?<\/div>/g);
      const [, lessonTitle, lesson] = html.match(/<span class="lesson-title">(.*?)<\/span>([\s\S]*?)<em/);
      const [verdict, outcomeFigures, expectedLesson, lessonFigures] = debriefs[hedge][market];
      const [expected, ...luck] = forecasts[hedge];
      equal(words(decision).includes('Sound risk management.'), hedge === 'dynamic', `${name}: decision verdict`);
      equal(facts(decision), risk, `${name}: figures behind the decision verdict`);
      equal(words(outcome).includes(verdict), true, `${name}: outcome verdict`);
      equal(facts(outcome), outcomeFigures, `${name}: figures behind the outcome verdict`);
      // Only +264 is inside the 1,000-coin band that app.js treats as a fair sample.
      equal(facts(chance), luck[market] === '+264' ? expected
        : `${luck[market]} ${gained ? 'above' : `below ${expected}`} ${expected}`, `${name}: luck`);
      equal(lessonTitle, expectedLesson, `${name}: debrief lesson`);
      equal(facts(lesson), lessonFigures.replace('ODDS', `${odds[0]}%`), `${name}: figures in the debrief lesson`);

      const comparison = rounds.$('hedgeComparison').innerHTML;
      const other = hedge === 'dynamic' ? 'Static hedge' : 'Dynamic hedge';
      equal(facts(comparison.split('<tbody>')[0]), `${label} ${other} ${occurred} ${label} ${other}`,
        `${name}: hedges compared`);
      if (hedge === 'static') {
        equal(rows(comparison).slice(1), [intervalHeadings, ...intervals[market]], `${name}: interval comparison`);
      }
      equal(rounds.$('summary').textContent.split('\n\n')[played], runSummary(played, omen, hedge, market, name),
        `${name}: summary`);
    }
  }
}

// "Read the Omens and Begin" stays on the page, so a student can press it again after any step. Like
// "Face Another Market", it must start a new round: nothing carries over from the last omen, and the
// summary has the first round only if its market was revealed.
const oneRound = [
  'drawBtn', 'toStrategies', 'checkDrill', 'toChoice', 'submitChoice', 'toReveal', 'revealBtn', 'toReflect',
];
for (let steps = oneRound.length; steps > 0; steps--) {
  const name = `Beginning again after ${oneRound[steps - 1]}`;
  const restarted = openPage();
  restarted.random = 0.1; // The Glut Looms, then a Gold Glut
  for (const button of oneRound.slice(0, steps)) {
    if (button === 'submitChoice') select(restarted, 'static', 'A glut is likely.');
    restarted.click(button);
  }
  restarted.random = 0.5; // Calm Before the Mint, then a Steady Market
  restarted.click('drawBtn');
  equal(['sec-choice', 'toReveal', 'sec-reveal', 'revealReminder', 'revealActions']
    .filter(id => !restarted.$(id).classList.contains('hidden')), [], `${name} closes Steps 2 and 3`);
  equal(['drillFeedback', 'choiceFeedback', 'revealResult', 'hedgeComparison']
    .filter(id => restarted.$(id).innerHTML), [], `${name} clears the last round's feedback and result`);
  equal([restarted.radios.some(radio => radio.checked), restarted.$('justification').value], [false, ''],
    `${name} clears the choice`);
  equal(strategyTable(restarted.$('strategyTable')), strategyRows('calm'),
    `${name} shows the new omen's strategy table, with no hedge marked`);

  chooseAndReveal(restarted, 'dynamic', 0.5, 'Calm is likely.');
  restarted.click('toReflect');
  const earlier = steps > oneRound.indexOf('revealBtn') ? [runSummary(1, 'loom', 'static', 0, 'A glut is likely.')] : [];
  equal(restarted.$('summary').textContent.split('\n\n').slice(1, -1),
    [...earlier, runSummary(earlier.length + 1, 'calm', 'dynamic', 1, 'Calm is likely.')],
    `${name}: the summary has each round that was revealed`);
}

// One student's session, from the first button to the summary they hand in. The usage counter here
// is broken, which must not interrupt the activity, and it records what it was sent.
const student = openPage();
const counted = [];
student.window.goatcounter = { count(event) { counted.push(event); throw new Error('Counter blocked'); } };
const startsHidden = Array.from(pageHTML.matchAll(/class="[^"]*\bhidden" id="([^"]+)"/g), ([, id]) => id);
let open = [];
// Press a button and check which parts of the page are open, including those it should open.
function press(button, ...opens) {
  student.click(button);
  open.push(...opens);
  const showing = startsHidden.filter(id => !student.$(id).classList.contains('hidden'));
  equal(showing, open, `Parts of the page open after ${button}`);
  if (opens[0]?.startsWith('sec-')) equal(student.scrolledTo, opens[0], `${button} moves the page to the step it opens`);
}

student.random = 0.1; // The Glut Looms
press('drawBtn', 'sec-omen', 'sec-brief');
press('toStrategies', 'sec-strategies');

// Each hint in the drill is a sum the student can finish by hand to reach the expected answer.
student.$('mathDrill').open = true;
press('checkDrill');
for (const [id, answer, sum] of [
  ['d-t0', '−600', '1,000 x -0.60'], ['d-t1', '−780', '1,000 x -0.78'],
  ['d-t2', '−800', '1,000 x -0.80'], ['d-t3', '−760', '1,000 x -0.76'],
  ['d-gold1', '+9,000', '-600 x (85 - 100)'], ['d-put1', '−10,000', '1,000 x (8 - 18)'],
  ['d-cum', '−1,600', '-1,000 + -4,000 + 5,000 + -1,600'],
]) {
  const feedback = student.$(`${id}-r`).textContent;
  equal(feedback.startsWith(`Expected ${answer}.`) && feedback.includes(sum), true, `${id}: the hint works out ${answer}`);
  student.$(id).value = handAnswers[id];
}
press('checkDrill');
equal(facts(student.$('drillFeedback').innerHTML), '−1,600 −22,000', 'The drill sets the hedged loss beside the naked one');
equal([student.$('d-t0-r').textContent, student.$('d-t0-r').classList.contains('bad')], ['Correct: −600', false],
  'A corrected answer is no longer marked wrong');

press('toChoice', 'sec-choice');
press('submitChoice');
equal(words(student.$('choiceFeedback').innerHTML), 'Select a strategy first.', 'The reveal waits for a choice');
select(student, 'naked', 'Keep the premium.');
press('submitChoice', 'toReveal');
select(student, 'static', '  Cheaper than rebalancing.  ');
press('submitChoice');
press('toReveal', 'sec-reveal');
student.random = 0.3; // Gold Glut
press('revealBtn', 'revealReminder', 'revealActions');
equal(student.focused, 'revealResult', 'The reveal moves keyboard focus to the result');
student.random = 0.9; // would be a Whipsaw
press('revealBtn');
equal(marketShown(student), 'Gold Glut', 'Pressing Reveal again does not draw another market');
press('toReflect', 'sec-reflect');
const fullSummary = (reflection, ...runs) => `GOLD & GAMMA: A DYNAMIC HEDGING SIMULATOR - DISCUSSION SUMMARY

${runs.join('\n\n')}

One lesson from the activity:
${reflection}`;
const firstRun = runSummary(1, 'loom', 'static', 0, 'Cheaper than rebalancing.');
equal(student.$('summary').textContent, fullSummary('[No reflection entered]', firstRun),
  'The summary has the last choice submitted');

student.random = 0.5; // Calm Before the Mint
open = ['sec-omen', 'sec-brief', 'sec-strategies', 'sec-reflect'];
press('replayBtn');
equal(['choiceFeedback', 'drillFeedback', 'revealResult', 'hedgeComparison'].map(id => student.$(id).innerHTML).join(''), '',
  'Another market clears the last round\'s feedback');
equal([student.radios.some(radio => radio.checked), student.$('justification').value, student.$('mathDrill').open],
  [false, '', false], 'Another market clears the choice and closes the drill');
chooseAndReveal(student, 'dynamic', 0.9); // Whipsaw
const bothRuns = [firstRun, runSummary(2, 'calm', 'dynamic', 2, '[none entered]')];

// Copying and printing bring the summary up to date first. If the browser refuses the copy, the
// page says so and selects the summary for the student to copy.
async function checkHandingIn() {
  let copied;
  student.navigator.clipboard = { async writeText(text) { copied = text; } };
  await student.click('copyBtn');
  equal(copied, fullSummary('[No reflection entered]', ...bothRuns), 'Copying takes both rounds');
  equal(student.$('copyStatus').textContent.startsWith('Summary copied.'), true, 'The page confirms the copy');
  student.navigator.clipboard.writeText = async () => { throw new Error('Clipboard blocked'); };
  await student.click('copyBtn');
  equal(student.$('copyStatus').textContent.startsWith('Clipboard access was blocked.'), true, 'A refused copy is reported');
  equal(student.selected === student.$('summary'), true, 'A refused copy selects the summary');

  let printed;
  student.window.print = () => { printed = student.$('summary').textContent; };
  student.$('reflection').value = ' Hedge the worst case. ';
  student.click('printBtn');
  equal(printed, fullSummary('Hedge the worst case.', ...bothRuns), 'Printing includes the reflection');
  student.type('reflection', 'Hedge the tail.');
  equal(student.$('summary').textContent, fullSummary('Hedge the tail.', ...bothRuns),
    'The summary follows the reflection as it is typed');

  // The page promises to store nothing about the student, so the counter hears only the steps taken.
  equal(counted.map(({ path }) => path).join(' '), 'start check-math check-math choose-naked choose-static ' +
    'reveal-glut face-another start choose-dynamic reveal-whipsaw copy-summary copy-summary',
  'The usage counter hears each step');
  equal(/premium|rebalancing|worst case|tail/.test(JSON.stringify(counted)), false,
    'The usage counter never hears what a student typed');
}

checkHandingIn().then(() => console.log(`${checks} hedge model checks passed.`));
