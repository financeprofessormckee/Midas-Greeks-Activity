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

console.log(`${checks} hedge model checks passed.`);
