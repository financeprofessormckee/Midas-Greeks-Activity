# Gold & Gamma: A Dynamic Hedging Simulator

**[Click Here to Launch the Interactive Activity](https://financeprofessormckee.github.io/Midas-Greeks-Activity/)**

Welcome! This repository hosts an interactive web-based teaching tool that walks students
through the option Greeks (delta, gamma, vega, theta) in the context of dynamic hedging.
Each round presents a market "omen," a set of candidate hedging strategies sized around
those Greeks, an optional delta-hedge math drill, and a reveal that scores the choice
against what the market actually did.

## Educator Guide: Classroom Integration

This simulation is designed as a supplementary tool for teaching **option Greeks** and
**dynamic delta hedging** in a derivatives or risk-management course.

### The Financial Model

To help students understand the underlying math, the tool relies on the following mechanics:
* **Strategy sizing:** Candidate hedges are sized directly off the position's delta, gamma,
  vega, and theta exposures for the scenario at hand.
* **Delta-hedge drill:** An optional practice step asks students to compute the shares (or
  contracts) needed to delta-hedge a given position before seeing the market outcome.
* **Reveal & scoring:** Each strategy's realized P/L is computed against the simulated market
  path and shown alongside the theoretically "lowest-risk" choice for comparison.

### Model tests

Run `node tests/model-tests.cjs` from the repository root to check hedge P/L, expected
P/L, worst-case strategy selection, the delta-hedge drill's answer key and input checking,
and which debrief lesson each kind of run receives. The tests also play whole rounds through
the page's own buttons, checking the odds of each draw, the tables, charts and verdicts, and
the discussion summary students submit. They use only Node.js built-ins.

### Accessibility

This activity has been audited against WCAG 2.2 Level AA, and against WCAG 2.1 Level AA including 4.1.1 Parsing. It conforms to both. The full conformance report, with measured contrast ratios and the ADA Title II statement, is in [ACCESSIBILITY.md](ACCESSIBILITY.md).

### License and Citation

The source code for this web application is licensed under the [MIT License](LICENSE). You
are free to use, modify, and distribute the software.

The pedagogical framing, narrative text, and specific simulation parameters (the "Gold &
Gamma" scenario) are the intellectual property of Eric McKee. If you use or adapt this
simulation for your own courses, please cite this repository.

---
*Created by [Eric McKee](https://github.com/financeprofessormckee).*
