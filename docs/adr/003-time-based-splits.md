# ADR-003: Chronological splits only

**Status:** accepted, 2026-12-19

## Context
Neighbouring hours are almost identical. A random split puts near-copies of test rows in training, and the score looks far better than it would in real use.

## Decision
- Every split is chronological. `Split` raises an error otherwise.
- UCI: train to October 2004, validation November to December, test from 1 January to 4 April 2005. The spec ended the test in February and left 831 rows unused.
- Settings are tuned on validation. The models are then refitted on train + validation and scored once on the test period.
- Macro-F1 is the headline score, always beside a majority-class baseline.
- A month-by-month comparison shows a frozen model against one retrained every month.

## Why refit
Only 44 usable training hours are "High" under EPA bands, against 153 once validation is included. Without the refit, K-NN finds none of the 331 High hours in the test period.

## Consequences
Scores are lower than a random split would give, and closer to what a user would see.
