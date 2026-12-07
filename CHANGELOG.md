# Changelog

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
