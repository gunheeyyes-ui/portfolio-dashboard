Implemented on isolated extension layer:
- KIS pre-entry market-status snapshots
- Shadow Auto special-status entry blocking
- Raw PnL preservation plus comparable integrity return
- Simulation integrity API and simulator panel
- Corporate-action-like price discontinuity quarantine
- Tests for no future leakage and reference-price discontinuity
- OOS snapshot quality gate before Ranking/Strategy persistence
- One-time verified quarantine for the incomplete 2026-09-15 market snapshot, with persistent-data backup and summary rebuild
- Price, volume and turnover of a recorded close come from KRX (`J`) quotes only, the official close. `diagnostics.<day>.quoteMarkets` in `strategy-oos-state.json` says so for each day; a day without it may hold NXT quotes from after the close
