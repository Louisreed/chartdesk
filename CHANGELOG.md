# Changelog

## 0.3.0 - 7 December 2026

The outlook now learns from its own calls, and only claims an edge it has proved.

### Added

- Learning loop: the server logs calls on every watched chart (1h, 4h, 1D) with what the chart looked like, scores them against what price did, and retrains daily on replayed history plus live calls.
- New models are adopted only if they beat chance and the current model on recent unseen data.
- With an adopted model, the outlook picks the direction with the clearest edge and shows its odds against chance, or says "No clear read" when neither direction has one.
- Chance odds shown on every call.
- Learning scoreboard (top-right menu): live record by chart, weekly hit rate against chance, every training run, and which kinds of target work, including your own lines.
- `npm run service:install` starts Chartdesk at login on macOS and keeps it running; `npm run learn` trains by hand.
- `npm run app:install` builds a native `Chartdesk.app` with its own icon and window.

### Changed

- Live calls are logged by the server instead of the browser, in `data/learn/`. The old `data/calls.json` is no longer used.

## 0.2.0 - 7 December 2026

The looking-glass release: Chartdesk now shows what is moving price, not just price itself.

### Added

- Market-context layers under **Indicators → Market context**: volume profile, liquidations, order-book walls, funding rate, open interest, long/short account share, aggressive buying versus selling, and the crypto Fear & Greed index.
- **Markets** tab: how the symbol has moved with stocks, the dollar, rates, gold, oil and the VIX over 30 days, plus this week's economic calendar for the currencies that matter to it.
- High-impact news releases marked on intraday charts.
- Outlook panel sections: direction across four timeframes, what traders are doing, news that can move the price, and how reliable the outlook has been.
- Track record: the outlook replays itself on past bars and compares its hit rate with a coin flip, and logs live calls to `data/calls.json`.
- Busiest traded prices and big order-book walls now count as levels in the outlook.
- Alerts: a bell on any line, plus alerts when the outlook changes or reaches a level. Shown in the app, as desktop notifications and with a sound.
- Roadmap in `ROADMAP.md`.

### Changed

- Lower indicator panels are more compact, so the price chart keeps its space.
- The banner shows the direction on each timeframe.

### Fixed

- App-drawn layers (outlook and news markers) no longer disappear when drawings are undone or reloaded.

## 0.1.0 - 7 December 2026

First release: local charting with unlimited drawings, crypto and stock data, 16 drawing tools, 23 indicators, a live plain-English outlook, daily backups, and export and import.
