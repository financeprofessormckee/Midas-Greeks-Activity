/* Gold & Gamma: A Dynamic Hedging Simulator
   Choice-first redesign. All state is in-memory only for the current page load.
   No identifiers, no storage, no submission — the LMS handles identity. */

/* ----------------------------- Analytics ----------------------------- */
// Fire an anonymous, aggregate GoatCounter event. Never throws — analytics must
// not break the activity, and it silently no-ops if the script is blocked/absent.
function trackEvent(path, title) {
  try {
    if (window.goatcounter && typeof window.goatcounter.count === 'function') {
      window.goatcounter.count({ path, title, event: true });
    }
  } catch (e) {
    /* analytics must never break the activity */
  }
}

/* ----------------------------- Model ----------------------------- */

const CONFIG = {
  N: 1000,        // total option exposure, ounces (10 contracts x 100)
  K: 100,         // strike
  S0: 100,        // starting gold price
  P0: 8,          // starting put value
  staticHedge: 600, // ounces sold once under the static strategy (= N x |delta_t0|)
};

// The three possible markets ("outcomes"). Each is a full path of the gold
// price S, the per-ounce put value P, and the put delta (negative) at the five
// stages t0..t4. Put value at t4 is intrinsic value, max(K - S, 0).
const PATHS = [
  {
    key: "glut", label: "Gold Glut", short: "Glut",
    blurb: "Midas floods the vaults. Gold craters from 100 to 85, panic spikes the puts, then settles at 70.",
    S:     [100, 85, 85, 85, 70],
    P:     [8, 18, 22, 17, 30],
    delta: [-0.60, -0.78, -0.80, -0.76, null],
  },
  {
    key: "steady", label: "Steady Market", short: "Steady",
    blurb: "The kingdom absorbs the new gold. The price barely moves and the puts quietly decay to nothing.",
    S:     [100, 100, 100, 102, 102],
    P:     [8, 7, 6, 3, 0],
    delta: [-0.60, -0.55, -0.52, -0.30, null],
  },
  {
    key: "whipsaw", label: "Whipsaw", short: "Whipsaw",
    blurb: "Gold dives to 85 on the glut, then a scarcity rumor snaps it back to 100 by expiration.",
    S:     [100, 85, 85, 100, 100],
    P:     [8, 18, 20, 6, 0],
    delta: [-0.60, -0.78, -0.79, -0.45, null],
  },
];

function pathByKey(k) { return PATHS.find((p) => p.key === k); }

// Short-put P/L over an interval: short side loses when the put gets pricier.
function shortPutPL(path, i) { return CONFIG.N * (path.P[i] - path.P[i + 1]); }
// Gold P/L over an interval given the gold position held during it.
function goldPL(pos, path, i) { return pos * (path.S[i + 1] - path.S[i]); }

// The three hedging strategies. totalPL(path) returns the cumulative P/L in coins.
const STRATEGIES = [
  {
    key: "naked", label: "Naked",
    desc: "Hold no gold; ride the short puts bare.",
    // Gold position is always 0, so P/L is purely the short-put leg.
    totalPL(path) {
      let pl = 0;
      for (let i = 0; i < 4; i++) pl += shortPutPL(path, i);
      return pl;
    },
  },
  {
    key: "static", label: "Static hedge",
    desc: "Sell 600 oz once at t0, then never rebalance.",
    // Constant short position of CONFIG.staticHedge ounces throughout.
    totalPL(path) {
      let pl = 0;
      const pos = -CONFIG.staticHedge;
      for (let i = 0; i < 4; i++) pl += goldPL(pos, path, i) + shortPutPL(path, i);
      return pl;
    },
  },
  {
    key: "dynamic", label: "Dynamic hedge",
    desc: "Rebalance gold to N x delta at every stage.",
    // Position held during interval i is the target set at t_i: N * delta[i].
    totalPL(path) {
      let pl = 0;
      for (let i = 0; i < 4; i++) {
        const pos = CONFIG.N * path.delta[i];
        pl += goldPL(pos, path, i) + shortPutPL(path, i);
      }
      return pl;
    },
  },
];

function strategyByKey(k) { return STRATEGIES.find((s) => s.key === k); }

// Omen cards. probs align with PATHS order: [glut, steady, whipsaw].
const OMENS = [
  {
    key: "loom",
    title: "The Glut Looms",
    flavor:
      "The royal forges roar day and night; the astrologer sees gold piling past the temple steps. " +
      "A collapse in the price looks far more likely than calm.",
    probs: [0.60, 0.20, 0.20],
  },
  {
    key: "calm",
    title: "Calm Before the Mint",
    flavor:
      "Midas has stayed his hand this season. The astrologer reads a quiet market in which the new gold " +
      "is absorbed and prices hold near where they began.",
    probs: [0.20, 0.60, 0.20],
  },
  {
    key: "cross",
    title: "Crosscurrents",
    flavor:
      "Conflicting signs: a glut one week, rumors of scarcity the next. The astrologer warns of a violent " +
      "round trip more than a one-way move.",
    probs: [0.30, 0.20, 0.50],
  },
];

/* ----------------------------- State ----------------------------- */

const state = {
  omen: null,
  chosenStrategy: null,
  justification: "",
  market: null,        // { path }
  reflection: "",
  runs: [],            // one record per completed reveal (supports replay)
};

/* --------------------------- Utilities --------------------------- */

const $ = (id) => document.getElementById(id);
const show = (id) => $(id).classList.remove("hidden");
const hide = (id) => $(id).classList.add("hidden");

// Signed integer coins with thousands separators and a real minus sign.
function fmt(n) {
  const r = Math.round(n);
  if (r === 0) return "0";
  const s = Math.abs(r).toLocaleString("en-US");
  return (r < 0 ? "−" : "+") + s;
}
// One-decimal signed (for expected P/L).
function fmt1(n) {
  const r = Math.round(n * 10) / 10;
  const s = Math.abs(r).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (r < 0 ? "−" : "+") + s;
}
function pct(p) { return Math.round(p * 100) + "%"; }

function radioValue(name) {
  const el = document.querySelector(`input[name="${name}"]:checked`);
  return el ? el.value : null;
}

// Expected P/L of a strategy under an omen's path probabilities.
function expectedPL(strategy, omen) {
  return PATHS.reduce((acc, p, i) => acc + omen.probs[i] * strategy.totalPL(p), 0);
}

// Worst-case P/L of a strategy over the omen's support (paths with prob > 0).
function worstCasePL(strategy, omen) {
  return Math.min(...PATHS.filter((_, i) => omen.probs[i] > 0).map((p) => strategy.totalPL(p)));
}

// The risk-minimizing strategy = the one whose worst case is least bad.
// Computed dynamically so the UI can never disagree with the table it shows.
function optimalStrategy(omen) {
  return STRATEGIES.reduce(
    (best, s) => {
      const w = worstCasePL(s, omen);
      return w > best.worst ? { key: s.key, label: s.label, worst: w } : best;
    },
    { key: null, label: null, worst: -Infinity }
  );
}

/* --------------------------- Rendering --------------------------- */

function renderOmenCard(o) {
  const rows = PATHS.map(
    (p, i) => `<tr><td>${p.label}</td><td>${pct(o.probs[i])}</td></tr>`
  ).join("");
  $("omenCard").innerHTML = `
    <div class="prophecy">
      <p class="prophecy-title">${o.title}</p>
      <p class="prophecy-flavor">${o.flavor}</p>
      <table class="data-table">
        <thead><tr><th>Possible market</th><th>Probability</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// One small inline-SVG price-path chart per market, on a shared y-scale.
function renderPricePaths() {
  let ymin = Infinity, ymax = -Infinity;
  PATHS.forEach((p) => p.S.forEach((v) => { if (v < ymin) ymin = v; if (v > ymax) ymax = v; }));
  const padY = (ymax - ymin) * 0.18 || 10;
  ymin -= padY; ymax += padY;
  $("pricePaths").innerHTML = PATHS.map((p) => pricePathSVG(p, ymin, ymax)).join("");
}

function pricePathSVG(p, ymin, ymax) {
  const W = 300, H = 200, padL = 34, padR = 14, padT = 22, padB = 32;
  const n = p.S.length;
  const xScale = (i) => padL + (i / (n - 1)) * (W - padL - padR);
  const yScale = (v) => padT + ((ymax - v) / (ymax - ymin)) * (H - padT - padB);
  const kY = yScale(CONFIG.K).toFixed(1);

  const line = p.S.map((v, i) => `${i ? "L" : "M"}${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`).join(" ");

  // The t0 dot is always at S = K = 100; the strike line already labels that
  // value, so we skip t0's redundant label (which is what crowded the K tag).
  const dots = p.S.map((v, i) => {
    const x = xScale(i).toFixed(1);
    const y = yScale(v);
    const circle = `<circle cx="${x}" cy="${y.toFixed(1)}" r="3.5" class="diag-dot"/>`;
    if (i === 0) return circle;
    const labelY = (v >= CONFIG.K ? y - 7 : y + 14).toFixed(1);
    return circle + `<text x="${x}" y="${labelY}" class="diag-val">${v}</text>`;
  }).join("");

  const ticks = p.S.map((_, i) =>
    `<text x="${xScale(i).toFixed(1)}" y="${H - padB + 14}" class="diag-tick" text-anchor="middle">t${i}</text>`
  ).join("");

  return `
    <figure class="diagram">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gold price path for ${p.label}">
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" class="diag-axis"/>
        <line x1="${padL}" y1="${kY}" x2="${W - padR}" y2="${kY}" class="diag-zero"/>
        <text x="${(padL + 3).toFixed(1)}" y="${(Number(kY) - 5).toFixed(1)}" class="diag-tick" text-anchor="start">K=${CONFIG.K}</text>
        <path d="${line}" class="diag-line"/>
        ${dots}
        ${ticks}
        <text x="${(W + padL - padR) / 2}" y="${H - 4}" class="diag-axis-title" text-anchor="middle">stage</text>
      </svg>
      <figcaption>${p.label}</figcaption>
    </figure>`;
}

// Read-only strategy x market P/L table, plus Worst case and E[P/L] columns.
// realizedKey (optional) highlights the column for the market that occurred.
function renderStrategyTable(tableId, realizedKey) {
  const o = state.omen;
  const opt = optimalStrategy(o);

  const head =
    `<tr><th>Strategy</th>` +
    PATHS.map((p, i) => {
      const cls = p.key === realizedKey ? ' class="col-realized"' : "";
      return `<th${cls}>${p.short}<br><span class="prob">${pct(o.probs[i])}</span></th>`;
    }).join("") +
    `<th>Worst case</th><th>E[P/L]</th></tr>`;

  const body = STRATEGIES.map((s) => {
    const rowCls = s.key === state.chosenStrategy ? ' class="row-chosen"' : "";
    const cells = PATHS.map((p) => {
      const cls = p.key === realizedKey ? ' class="col-realized"' : "";
      return `<td${cls}>${fmt(s.totalPL(p))}</td>`;
    }).join("");
    const youMark = s.key === state.chosenStrategy ? ' <span class="tag-you">&larr; you</span>' : "";
    const optMark = s.key === opt.key ? ' <span class="tag-opt">&#9733; lowest risk</span>' : "";
    const wCls = s.key === opt.key ? ' class="ev-best"' : "";
    return `<tr${rowCls}><td>${s.label}${youMark}${optMark}</td>${cells}` +
      `<td${wCls}>${fmt(worstCasePL(s, o))}</td><td>${fmt1(expectedPL(s, o))}</td></tr>`;
  }).join("");

  const t = $(tableId);
  t.querySelector("thead").innerHTML = head;
  t.querySelector("tbody").innerHTML = body;
}

/* --------------------- Distribution charts --------------------- */

// One strategy's probability-weighted P/L distribution under the omen.
// Each bar is a possible market: width is its probability, height is the P/L
// from a zero baseline (green above / maroon below). The realized market's bar
// is outlined, and a dashed line marks the strategy's expected P/L. ymin/ymax
// are passed in so paired charts share one scale.
function distributionSVG(strategy, omen, realizedKey, ymin, ymax, roleLabel) {
  const W = 300, H = 210, padL = 12, padR = 12, padT = 26, padB = 40;
  const plotW = W - padL - padR;
  const yScale = (v) => padT + ((ymax - v) / (ymax - ymin)) * (H - padT - padB);
  const y0 = yScale(0);

  const n = PATHS.length;
  const gap = 8;
  const usable = plotW - gap * (n + 1);
  let x = padL + gap;
  const bars = PATHS.map((p, i) => {
    const pl = strategy.totalPL(p);
    const w = Math.max(omen.probs[i] * usable, 6);
    const cx = x + w / 2;
    const yPL = yScale(pl);
    const top = pl >= 0 ? yPL : y0;
    const h = Math.max(Math.abs(yPL - y0), 1);
    const cls = (pl >= 0 ? "dist-bar-pos" : "dist-bar-neg") + (p.key === realizedKey ? " dist-bar-realized" : "");
    const rect = `<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" class="${cls}"/>`;
    const labelY = (pl >= 0 ? top - 4 : top + h + 11).toFixed(1);
    const valTxt = `<text x="${cx.toFixed(1)}" y="${labelY}" class="diag-val">${fmt(pl)}</text>`;
    const tick = `<text x="${cx.toFixed(1)}" y="${(H - padB + 14).toFixed(1)}" class="diag-tick" text-anchor="middle">${p.short}</text>`;
    const prob = `<text x="${cx.toFixed(1)}" y="${(H - padB + 26).toFixed(1)}" class="diag-tick" text-anchor="middle">${pct(omen.probs[i])}</text>`;
    x += w + gap;
    return rect + valTxt + tick + prob;
  }).join("");

  const ev = expectedPL(strategy, omen);
  const evY = yScale(ev);
  const evLine = `<line x1="${padL}" y1="${evY.toFixed(1)}" x2="${W - padR}" y2="${evY.toFixed(1)}" class="dist-ev"/>`;
  const evLabel = `<text x="${(W - padR).toFixed(1)}" y="${(evY - 3).toFixed(1)}" class="diag-tick" text-anchor="end">E ${fmt1(ev)}</text>`;
  const zero = `<line x1="${padL}" y1="${y0.toFixed(1)}" x2="${W - padR}" y2="${y0.toFixed(1)}" class="dist-zero"/>`;

  return `
    <figure class="diagram">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="P/L distribution for ${strategy.label} under ${omen.title}">
        ${zero}
        ${evLine}
        ${bars}
        ${evLabel}
      </svg>
      <figcaption>${roleLabel}: ${strategy.label}</figcaption>
    </figure>`;
}

// Two distribution charts side by side: the student's book against the most
// useful contrast. If they already chose the lowest-risk book, contrast it with
// the naked book (the disaster they avoided); otherwise contrast with the
// lowest-risk book they passed up. Both charts share a single y-scale.
function renderDistribution(chosen, omen, realizedKey) {
  const opt = optimalStrategy(omen);
  const sameAsOpt = chosen.key === opt.key;
  const right = sameAsOpt ? strategyByKey("naked") : strategyByKey(opt.key);
  const rightRole = sameAsOpt ? "Naked book" : "Lowest risk";

  let ymin = 0, ymax = 0;
  [chosen, right].forEach((s) => PATHS.forEach((p) => {
    const v = s.totalPL(p);
    if (v < ymin) ymin = v;
    if (v > ymax) ymax = v;
  }));
  const pad = (ymax - ymin) * 0.18 || 1000;
  ymin -= pad; ymax += pad;

  return `
    <h3>What you were really choosing between</h3>
    <p class="small">
      Each bar is one market the omen could have dealt &mdash; its <strong>width</strong> is that market's
      probability and its <strong>height</strong> is the P/L (green above the line, red below). The dashed line is
      the strategy's expected P/L; the <strong>outlined</strong> bar is the market that actually drew. Both charts
      share one scale, so the deeper a bar plunges, the bigger the disaster that book was exposed to.
    </p>
    <div class="diagram-grid dist-grid">
      ${distributionSVG(chosen, omen, realizedKey, ymin, ymax, "Your hedge")}
      ${distributionSVG(right, omen, realizedKey, ymin, ymax, rightRole)}
    </div>`;
}

/* ----------------- Interval-by-interval comparison ----------------- */

// Gold held during interval i. Each position is set at t_i, before the move.
function goldPosition(strategyKey, path, i) {
  if (strategyKey === "naked") return 0;
  if (strategyKey === "static") return -CONFIG.staticHedge;
  return CONFIG.N * path.delta[i];
}

// The student's hedge beside one alternative: the dynamic hedge, or the static
// hedge if they chose dynamic. gap is always the student's P/L minus the other's.
function compareHedges(chosenKey, path) {
  const otherKey = chosenKey === "dynamic" ? "static" : "dynamic";
  const leg = (key, i) => {
    const pos = goldPosition(key, path, i);
    const gold = goldPL(pos, path, i);
    return { pos, gold, net: gold + shortPutPL(path, i) };
  };
  const rows = [0, 1, 2, 3].map((i) => {
    const mine = leg(chosenKey, i);
    const other = leg(otherKey, i);
    return {
      label: `t${i} → t${i + 1}`,
      from: path.S[i], to: path.S[i + 1], delta: path.delta[i],
      put: shortPutPL(path, i), mine, other, gap: mine.net - other.net,
    };
  });
  const sum = (get) => rows.reduce((acc, r) => acc + get(r), 0);
  return {
    chosen: strategyByKey(chosenKey), other: strategyByKey(otherKey), rows,
    totals: {
      put: sum((r) => r.put),
      mine: { gold: sum((r) => r.mine.gold), net: sum((r) => r.mine.net) },
      other: { gold: sum((r) => r.other.gold), net: sum((r) => r.other.net) },
      gap: sum((r) => r.gap),
    },
    decisive: rows.reduce((best, r) => (Math.abs(r.gap) > Math.abs(best.gap) ? r : best)),
  };
}

function explainDecisiveInterval(c) {
  const r = c.decisive;
  const count = (n) => Math.abs(Math.round(n)).toLocaleString("en-US");
  const name = (s) => (s.key === "naked" ? "naked book" : s.label.toLowerCase());
  const holding = (pos) => (Math.round(pos) === 0 ? "holding no gold" : `short ${count(pos)} oz`);

  // The larger short position is the one that gains more when gold falls.
  const mineShorter = r.mine.pos < r.other.pos;
  const shorter = mineShorter ? c.chosen : c.other;
  const verb = r.to > r.from ? "cost it" : "earned it";
  const rest = c.totals.gap - r.gap;
  const othersMatch = c.rows.every((x) => x === r || Math.abs(x.gap) < 0.5);

  const closing = othersMatch
    ? `The two had the same P/L in each of the other three intervals, so this one explains the entire ` +
      `${count(c.totals.gap)}-coin difference in final P/L.`
    : `Your P/L minus the ${name(c.other)}'s was ${fmt(r.gap)} here and ${fmt(rest)} across the other three ` +
      `intervals, which leaves ${fmt(c.totals.gap)} in final P/L.`;

  return `<p><strong>${r.label}</strong> made the largest difference. Gold ${r.to > r.from ? "rose" : "fell"} from ` +
    `${r.from} to ${r.to}. The put delta was ${fmtDelta(r.delta)} when the interval opened, and your ` +
    `${name(c.chosen)} was ${holding(r.mine.pos)} while the ${name(c.other)} was ${holding(r.other.pos)}.</p>` +
    `<p>The ${name(shorter)} was short ${count(r.mine.pos - r.other.pos)} oz more, which ${verb} ` +
    `${count(r.gap)} coins on that move. ${closing}</p>`;
}

function fmtDelta(d) { return (d < 0 ? "−" : "") + Math.abs(d).toFixed(2); }

function hedgeComparisonHTML(chosenKey, path) {
  const c = compareHedges(chosenKey, path);
  const legCells = (leg) => `<td class="group-start">${fmt(leg.pos)}</td><td>${fmt(leg.gold)}</td><td>${fmt(leg.net)}</td>`;
  const legHeads =
    `<th scope="col" class="group-start">Gold held (oz)</th><th scope="col">Gold P/L</th><th scope="col">Net P/L</th>`;
  const body = c.rows.map((r) =>
    `<tr><th scope="row">${r.label}</th><td>${r.from} &rarr; ${r.to}</td><td>${fmtDelta(r.delta)}</td>` +
    `<td>${fmt(r.put)}</td>${legCells(r.mine)}${legCells(r.other)}</tr>`
  ).join("");
  const totalCells = (t) => `<td class="group-start"></td><td>${fmt(t.gold)}</td><td>${fmt(t.net)}</td>`;

  return `
    <details class="hedge-compare">
      <summary>How did my hedge compare?</summary>
      <div class="hedge-compare__body">
        <p class="small">
          You chose <strong>${c.chosen.label}</strong>. This table sets it beside <strong>${c.other.label}</strong>
          on the ${path.label} path. The gold held is set when each interval opens, before the price moves.
          Gold P/L is that position times the price change, and net P/L adds the short-put P/L, which is the same
          for both. All P/L is in royal coins.
        </p>
        <div class="table-scroll" role="region" aria-label="Interval-by-interval hedge comparison" tabindex="0">
          <table class="data-table compare-table">
            <thead>
              <tr>
                <th scope="col" rowspan="2">Interval</th>
                <th scope="col" rowspan="2">Gold price</th>
                <th scope="col" rowspan="2">Opening put delta</th>
                <th scope="col" rowspan="2">Short-put P/L</th>
                <th scope="colgroup" colspan="3" class="group-start">Your choice: ${c.chosen.label}</th>
                <th scope="colgroup" colspan="3" class="group-start">Comparison: ${c.other.label}</th>
              </tr>
              <tr>${legHeads}${legHeads}</tr>
            </thead>
            <tbody>${body}</tbody>
            <tfoot>
              <tr><th scope="row">Total</th><td></td><td></td><td>${fmt(c.totals.put)}</td>` +
              `${totalCells(c.totals.mine)}${totalCells(c.totals.other)}</tr>
            </tfoot>
          </table>
        </div>
        <p class="scroll-hint">Tip: scroll the table sideways to see every column.</p>
        <p class="small">
          Find the interval where the two net P/L figures are furthest apart, and work out why from the gold held.
          Then open the answer.
        </p>
        <details class="hedge-compare__answer">
          <summary>Which interval mattered most?</summary>
          ${explainDecisiveInterval(c)}
        </details>
      </div>
    </details>`;
}

/* ----------------------- Key-lesson library ----------------------- */

// Named, targeted debrief lessons (Ea-Nasir style). Each is a function of the
// run context so every figure stays live and matches the table exactly. Bodies
// never hard-code coins.
const LESSON_LIBRARY = {
  gammaWhipsaw: (c) => {
    const staticPL = strategyByKey("static").totalPL(c.path);
    return {
      title: "Gamma is not free — even when you hedge correctly",
      body:
        `Running the dynamic hedge was a defensible call, yet through this round-trip it booked ` +
        `<span class="payoff-${c.myPL >= 0 ? "highlight" : "loss"}">${fmt(c.myPL)}</span> against the static ` +
        `hedge's ${fmt(staticPL)}. Rebalancing made you sell gold after it fell and buy it back as it recovered ` +
        `&mdash; locking in the very swing the static book simply rode through. That round-trip cost is ` +
        `<strong>gamma</strong>: the more a moving delta forces you to trade, the more a reversal charges you. ` +
        `Delta-neutral is not cost-neutral.`,
    };
  },
  paidInSafety: (c) => {
    const nakedWorst = worstCasePL(strategyByKey("naked"), c.o);
    const nakedGlut = strategyByKey("naked").totalPL(pathByKey("glut"));
    return {
      title: "You were paid in safety, not in coins",
      body:
        `Hedging never promised a profit &mdash; it caps the damage. Your ${c.chosen.label} lost ${fmt(c.myPL)} ` +
        `this time, but it carried the smallest worst case under the omen (${fmt(c.opt.worst)}) against ` +
        `${fmt(nakedWorst)} for a naked book. The protection was real: in a Gold Glut the naked book loses ` +
        `${fmt(nakedGlut)} while your hedge holds near ${fmt(c.opt.worst)}.`,
    };
  },
  tailYouLeftOpen: (c) => {
    const optPathPL = strategyByKey(c.opt.key).totalPL(c.path);
    return {
      title: "The tail you left open is the one that hit",
      body:
        `Your ${c.chosen.label} booked <span class="payoff-loss">${fmt(c.myPL)}</span> on this ${c.path.label}. ` +
        `The ${c.opt.label} &mdash; the smallest-worst-case book under this omen &mdash; would have held that to ` +
        `${fmt(optPathPL)}. The risk you chose not to pay down is exactly the risk the market collected on.`,
    };
  },
  luckFlattersRisk: (c) => {
    const chosenWorst = worstCasePL(c.chosen, c.o);
    return {
      title: "Good outcomes flatter risky decisions",
      body:
        `You came out ahead (<span class="payoff-highlight">${fmt(c.myPL)}</span>) &mdash; but not on the safest ` +
        `book. Your worst case under this omen was ${fmt(chosenWorst)}, against ${fmt(c.opt.worst)} for the ` +
        `${c.opt.label}, and the Gold Glut that would have triggered it carried a ${pct(c.o.probs[0])} probability ` +
        `here. A profitable draw doesn't validate the risk you ran; the bad path just stayed away this time.`,
    };
  },
  overHedgedCalm: (c) => {
    const nakedPathPL = strategyByKey("naked").totalPL(c.path);
    const nakedGlut = strategyByKey("naked").totalPL(pathByKey("glut"));
    return {
      title: "Insurance you didn't end up needing",
      body:
        `The calm market arrived and the hedge looks expensive in hindsight &mdash; a naked book would have booked ` +
        `${fmt(nakedPathPL)} here by just keeping the premium. But you couldn't know that ex ante, and your ` +
        `${c.chosen.label} was still the smallest-worst-case call under the omen. What you paid for was the Gold ` +
        `Glut that never came, where the naked book loses ${fmt(nakedGlut)}.`,
    };
  },
  defensibleAndKind: (c) => {
    const nakedGlut = strategyByKey("naked").totalPL(pathByKey("glut"));
    return {
      title: "A defensible decision met a kind market",
      body:
        `You ran the ${c.chosen.label} &mdash; the smallest worst case under the omen &mdash; and the market ` +
        `cooperated, booking <span class="payoff-highlight">${fmt(c.myPL)}</span>. The real value of that choice ` +
        `was the path that didn't print: the Gold Glut where a naked book loses ${fmt(nakedGlut)} while your hedge ` +
        `holds near ${fmt(c.opt.worst)}.`,
    };
  },
};

// Pick the most diagnostic lesson for this run, most-specific first.
function selectLesson(c) {
  if (
    c.chosen.key === "dynamic" && c.path.key === "whipsaw" &&
    strategyByKey("dynamic").totalPL(c.path) < strategyByKey("static").totalPL(c.path)
  ) return "gammaWhipsaw";
  if (c.decisionGood && !c.outcomeGood) return "paidInSafety";
  if (!c.decisionGood && !c.outcomeGood) return "tailYouLeftOpen";
  if (!c.decisionGood && c.outcomeGood) return "luckFlattersRisk";
  if (c.decisionGood && c.outcomeGood && c.path.key === "steady") return "overHedgedCalm";
  return "defensibleAndKind";
}

const LESSON_CODA = "Judge a hedge by the distribution of markets you might have drawn, not the one that printed.";

/* ----------------------------- Flow ----------------------------- */

function drawOmen() {
  trackEvent('start', 'Activity started (omen drawn)');
  clearRun(); // every omen starts a new run, whichever button deals it
  state.omen = OMENS[Math.floor(Math.random() * OMENS.length)];

  renderOmenCard(state.omen);
  renderPricePaths();
  renderStrategyTable("strategyTable", null);

  const opt = optimalStrategy(state.omen);
  const nakedWorst = worstCasePL(strategyByKey("naked"), state.omen);
  $("strategyNote").innerHTML =
    `The <strong>&#9733; lowest-risk</strong> strategy &mdash; the smallest worst case &mdash; is the ` +
    `<strong>${opt.label}</strong> at ${fmt(opt.worst)} coins, against ${fmt(nakedWorst)} for the naked book. ` +
    `That protection isn't free: the naked and static books keep more <em>upside</em> when the glut never comes ` +
    `(+8,000 in coins), and in a whipsaw the dynamic hedge's constant rebalancing can even trail the simpler static ` +
    `hedge. Hedging buys a smaller disaster, not a bigger jackpot.`;

  show("sec-omen");
  show("sec-brief");
  $("sec-omen").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* --------------------------- Optional math drill --------------------------- */

function parseNumberInput(value) {
  if (typeof value !== "string") return NaN;
  const cleaned = value.replace(/,/g, "").replace(/[\s−]/g, (m) => (m === "−" ? "-" : "")).trim();
  if (cleaned === "") return NaN;
  return Number(cleaned);
}
function isClose(actual, expected, tol = 0.5) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tol;
}
function setResult(id, ok, msg) {
  const el = $(id);
  if (!el) return;
  el.classList.remove("ok", "bad");
  el.classList.add(ok ? "ok" : "bad");
  el.textContent = msg;
}
function checkNumericFields(spec) {
  let allCorrect = true, wrongCount = 0;
  for (const f of spec) {
    const val = parseNumberInput($(f.inputId).value);
    if (isClose(val, f.expected)) {
      setResult(f.resultId, true, `Correct: ${fmt(f.expected)}`);
    } else {
      allCorrect = false; wrongCount += 1;
      setResult(f.resultId, false, `Expected ${fmt(f.expected)}.${f.hint ? " " + f.hint : ""}`);
    }
  }
  return { allCorrect, wrongCount };
}

function checkDrill() {
  trackEvent('check-math', 'Opened the optional math drill');
  // Answer key is the Glut path under the dynamic hedge (the validated -1,600 run).
  const num = checkNumericFields([
    { inputId: "d-t0", resultId: "d-t0-r", expected: -600, hint: "N x delta = 1,000 x -0.60." },
    { inputId: "d-t1", resultId: "d-t1-r", expected: -780, hint: "1,000 x -0.78." },
    { inputId: "d-t2", resultId: "d-t2-r", expected: -800, hint: "1,000 x -0.80." },
    { inputId: "d-t3", resultId: "d-t3-r", expected: -760, hint: "1,000 x -0.76." },
    { inputId: "d-gold1", resultId: "d-gold1-r", expected: 9000, hint: "Held -600 oz during the crash: -600 x (85 - 100)." },
    { inputId: "d-put1", resultId: "d-put1-r", expected: -10000, hint: "Short put: 1,000 x (8 - 18). A rising put hurts the short side." },
    { inputId: "d-cum", resultId: "d-cum-r", expected: -1600, hint: "Sum the four hedged intervals: -1,000 + -4,000 + 5,000 + -1,600." },
  ]);
  const fb = $("drillFeedback");
  if (num.allCorrect) {
    fb.innerHTML =
      `<div class="feedback-box feedback-good"><strong>That's the dynamic hedge.</strong> Targets grow more negative as ` +
      `gold falls (you sell more gold), and the cumulative hedged loss is just <span class="payoff-loss">−1,600</span> ` +
      `&mdash; against the <span class="payoff-loss">−22,000</span> a naked book would lose on this same path.</div>`;
  } else {
    fb.innerHTML =
      `<div class="feedback-box feedback-partial"><strong>Some answers are off.</strong> Read the hints under each cell. ` +
      `Remember: a short put is hedged by <em>selling</em> gold, so targets are negative; and use the gold position held ` +
      `<em>before</em> each move.</div>`;
  }
}

/* --------------------------- Choice & reveal --------------------------- */

function submitChoice() {
  const sel = radioValue("strategy");
  const fb = $("choiceFeedback");
  if (!sel) {
    fb.innerHTML = `<div class="feedback-box feedback-partial">Select a strategy first.</div>`;
    return;
  }
  state.chosenStrategy = sel;
  state.justification = $("justification").value.trim();

  const opt = optimalStrategy(state.omen);
  const chosen = strategyByKey(sel);
  trackEvent('choose-' + sel, 'Chose ' + chosen.label + ' hedge');
  const matched = sel === opt.key;
  renderStrategyTable("strategyTable", null); // re-render so "you" tag shows on the chosen row

  const cls = matched ? "feedback-good" : "feedback-info";
  const verdict = matched
    ? `You chose the <strong>${chosen.label}</strong> &mdash; the strategy with the smallest worst-case loss (${fmt(opt.worst)} coins). That is the risk-minimizing choice.`
    : `You chose the <strong>${chosen.label}</strong> (worst case ${fmt(worstCasePL(chosen, state.omen))} coins). The smallest worst case belongs to the <strong>${opt.label}</strong> (${fmt(opt.worst)} coins).`;

  fb.innerHTML = `<div class="feedback-box ${cls}">${verdict}</div>`;
  show("toReveal");
}

function revealMarket() {
  const o = state.omen;
  // Weighted random draw over PATHS using the omen probabilities.
  const r = Math.random();
  let cum = 0, path = PATHS[PATHS.length - 1];
  for (let i = 0; i < PATHS.length; i++) {
    cum += o.probs[i];
    if (r <= cum) { path = PATHS[i]; break; }
  }
  state.market = { path };
  trackEvent('reveal-' + path.key, 'Market revealed: ' + path.label);

  const chosen = strategyByKey(state.chosenStrategy);
  const myPL = chosen.totalPL(path);
  const myClass = myPL >= 0 ? "payoff-highlight" : "payoff-loss";

  // Ex post: best strategy on the realized path, and regret.
  const bestExPost = Math.max(...STRATEGIES.map((s) => s.totalPL(path)));
  const regret = bestExPost - myPL;
  const bestLabels = STRATEGIES.filter((s) => s.totalPL(path) === bestExPost).map((s) => s.label).join(" or ");

  const opt = optimalStrategy(o);
  const decisionGood = state.chosenStrategy === opt.key;
  const outcomeGood = myPL >= 0;

  // Skill vs. luck: how far the realized P/L sits from the expected P/L of the
  // strategy the student actually ran.
  const expChosen = expectedPL(chosen, o);
  const luck = myPL - expChosen;
  const LUCK_BAND = 1000; // coins; within this, the run was a fair sample

  // Pick the named debrief lesson for this run.
  const ctx = { chosen, o, myPL, path, opt, decisionGood, outcomeGood };
  const lesson = LESSON_LIBRARY[selectLesson(ctx)](ctx);

  state.runs.push({
    omenTitle: o.title,
    chosenLabel: chosen.label,
    justification: state.justification,
    optimalLabel: opt.label,
    optimalWorst: opt.worst,
    marketLabel: path.label,
    myPL,
    payoffs: Object.fromEntries(STRATEGIES.map((s) => [s.key, s.totalPL(path)])),
    expecteds: Object.fromEntries(STRATEGIES.map((s) => [s.key, expectedPL(s, o)])),
    worsts: Object.fromEntries(STRATEGIES.map((s) => [s.key, worstCasePL(s, o)])),
    regret, decisionGood, outcomeGood,
    expChosen, luck, lessonTitle: lesson.title,
  });

  // Two-axis verdict.
  const decisionLine = decisionGood
    ? `<strong>Sound risk management.</strong> You ran the <strong>${chosen.label}</strong>, the strategy with the smallest worst-case loss (${fmt(opt.worst)} coins) under &ldquo;${o.title}.&rdquo; That is the choice a risk desk can defend before knowing the outcome.`
    : `<strong>You carried more risk than you had to.</strong> You ran the <strong>${chosen.label}</strong> (worst case ${fmt(worstCasePL(chosen, o))} coins). The smallest worst case belonged to the <strong>${opt.label}</strong> (${fmt(opt.worst)} coins).`;

  let outcomeLine;
  if (myPL === bestExPost) {
    outcomeLine = `<strong>Best outcome on this path.</strong> Your ${chosen.label} booked <span class="${myClass}">${fmt(myPL)}</span> &mdash; no strategy did better in a ${path.label}.`;
  } else if (outcomeGood) {
    outcomeLine = `<strong>Profitable, but not the best.</strong> Your ${chosen.label} booked <span class="${myClass}">${fmt(myPL)}</span>. The ${bestLabels} would have booked ${fmt(bestExPost)} in this ${path.label} (regret of ${fmt(regret)}).`;
  } else {
    outcomeLine = `<strong>A loss this time.</strong> Your ${chosen.label} booked <span class="${myClass}">${fmt(myPL)}</span>. The ${bestLabels} would have booked ${fmt(bestExPost)} in this ${path.label} (regret of ${fmt(regret)}).`;
  }

  // Skill vs. luck axis.
  let luckLine;
  if (Math.abs(luck) < LUCK_BAND) {
    luckLine = `This run tracked your strategy's expected value (E[P/L] = <strong>${fmt1(expChosen)}</strong>) closely &mdash; a fair sample of the decision you made.`;
  } else if (luck > 0) {
    luckLine = `You finished <strong>${fmt(luck)}</strong> above your strategy's expected value of <strong>${fmt1(expChosen)}</strong>. That gap is luck stacked on your choice, not skill &mdash; don't over-update from a single draw.`;
  } else {
    luckLine = `You finished <strong>${fmt(luck)}</strong> below your strategy's expected value of <strong>${fmt1(expChosen)}</strong>. That gap is bad luck on the same decision &mdash; replay this omen enough times and the average moves toward ${fmt1(expChosen)}.`;
  }

  const scrollHintHTML = `<p class="scroll-hint">Tip: scroll the table sideways to see every column.</p>`;

  $("revealResult").innerHTML = `
    <p class="reveal-headline">The market is: ${path.label}.</p>
    <p class="small">${path.blurb}</p>
    <p>P/L from your chosen strategy (<strong>${chosen.label}</strong>):
       <span class="${myClass}">${fmt(myPL)} coins</span></p>

    <h3>The full picture</h3>
    <p class="small">
      Each row is a strategy; each market column carries its probability. The highlighted column is the market
      that actually occurred (your <em>ex post</em> result). The <em>Worst case</em> and <em>E[P/L]</em> columns are the
      <em>ex ante</em> view that should drive the decision &mdash; &#9733; marks the smallest worst case.
    </p>
    <div class="table-scroll">
      <table class="data-table results-matrix" id="revealMatrix"><thead></thead><tbody></tbody></table>
    </div>
    ${scrollHintHTML}

    ${renderDistribution(chosen, o, path.key)}

    <div class="verdict">
      <div class="verdict-axis"><span class="verdict-tag">Decision (ex ante)</span>${decisionLine}</div>
      <div class="verdict-axis"><span class="verdict-tag">Outcome (ex post)</span>${outcomeLine}</div>
      <div class="verdict-axis"><span class="verdict-tag">Skill vs. luck</span>${luckLine}</div>
      <p class="verdict-synthesis">
        <span class="lesson-title">${lesson.title}</span>${lesson.body}
        <em class="lesson-coda">${LESSON_CODA}</em>
      </p>
    </div>`;

  renderStrategyTable("revealMatrix", path.key);
  $("hedgeComparison").innerHTML = hedgeComparisonHTML(chosen.key, path);

  // Only hint at sideways scrolling when the matrix actually overflows.
  const scroller = $("revealResult").querySelector(".table-scroll");
  const matrix = $("revealResult").querySelector(".results-matrix");
  const hint = $("revealResult").querySelector(".scroll-hint");
  if (matrix.scrollWidth <= scroller.clientWidth + 2) hint.style.display = "none";

  show("revealReminder");
  show("revealActions");

  // Move focus to the result region so keyboard and screen-reader users land on
  // the market outcome instead of staying on the (now spent) Reveal button.
  $("revealResult").focus({ preventScroll: true });
}

// Clear per-run state and UI. Completed runs stay in state.runs so the
// discussion summary can span multiple attempts.
function clearRun() {
  state.omen = null;
  state.chosenStrategy = null;
  state.justification = "";
  state.market = null;

  const sel = document.querySelector('input[name="strategy"]:checked');
  if (sel) sel.checked = false;
  $("justification").value = "";
  $("choiceFeedback").innerHTML = "";
  $("drillFeedback").innerHTML = "";
  $("revealResult").innerHTML = "";
  $("hedgeComparison").innerHTML = "";

  ["sec-choice", "sec-reveal"].forEach((id) => hide(id));
  hide("toReveal");
  hide("revealReminder");
  hide("revealActions");
  $("mathDrill").open = false;
}

function faceAnotherMarket() {
  trackEvent('face-another', 'Faced another market');
  drawOmen();
}

/* --------------------------- Summary --------------------------- */

function buildDiscussionSummary() {
  let runsBlock = "No markets faced yet.";
  if (state.runs.length) {
    runsBlock = state.runs.map((run, i) => {
      const plLines = STRATEGIES.map(
        (s) => `    ${s.label}: realized ${fmt(run.payoffs[s.key])} | worst ${fmt(run.worsts[s.key])} | E ${fmt1(run.expecteds[s.key])}`
      ).join("\n");
      return `Run ${i + 1} - Omen: ${run.omenTitle}
  Hedge I chose: ${run.chosenLabel}
  My reasoning: ${run.justification || "[none entered]"}
  Lowest-risk strategy: ${run.optimalLabel} (worst case ${fmt(run.optimalWorst)})
  Realized market: ${run.marketLabel}
  Strategy results:
${plLines}
  P/L from my choice: ${fmt(run.myPL)} (regret vs best this market: ${fmt(run.regret)})
  My strategy's E[P/L]: ${fmt1(run.expChosen)} | luck (realized - E): ${fmt(run.luck)}
  Risk-minimizing decision (chose lowest worst case)? ${run.decisionGood ? "Yes" : "No"}
  Profitable outcome this market? ${run.outcomeGood ? "Yes" : "No"}
  Lesson: "${run.lessonTitle}"`;
    }).join("\n\n");
  }

  return `GOLD & GAMMA: A DYNAMIC HEDGING SIMULATOR - DISCUSSION SUMMARY

${runsBlock}

One lesson from the activity:
${state.reflection || "[No reflection entered]"}`.trim();
}

function refreshSummary() {
  state.reflection = $("reflection").value.trim();
  $("summary").textContent = buildDiscussionSummary();
}

async function copySummary() {
  trackEvent('copy-summary', 'Copied discussion summary');
  refreshSummary();
  const text = $("summary").textContent;
  const status = $("copyStatus");
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = "Summary copied. Paste it into the discussion board.";
  } catch (e) {
    status.textContent =
      "Clipboard access was blocked. The summary is shown below — select it and copy manually (Ctrl/Cmd+C).";
    const range = document.createRange();
    range.selectNodeContents($("summary"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

/* ----------------------------- Wiring ----------------------------- */

function wire() {
  $("drawBtn").addEventListener("click", drawOmen);

  $("toStrategies").addEventListener("click", () => {
    show("sec-strategies");
    $("sec-strategies").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("checkDrill").addEventListener("click", checkDrill);

  $("toChoice").addEventListener("click", () => {
    show("sec-choice");
    $("sec-choice").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("submitChoice").addEventListener("click", submitChoice);

  $("toReveal").addEventListener("click", () => {
    show("sec-reveal");
    $("sec-reveal").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("revealBtn").addEventListener("click", () => {
    if (state.market) return; // draw once per run
    revealMarket();
  });

  $("replayBtn").addEventListener("click", faceAnotherMarket);

  $("toReflect").addEventListener("click", () => {
    show("sec-reflect");
    refreshSummary();
    $("sec-reflect").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  $("reflection").addEventListener("input", refreshSummary);
  $("copyBtn").addEventListener("click", copySummary);
  $("printBtn").addEventListener("click", () => { refreshSummary(); window.print(); });
}

wire();
