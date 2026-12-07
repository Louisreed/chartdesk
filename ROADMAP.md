# Roadmap

Ideas for Chartdesk that are not built yet, roughly in order of value. Anything marked **paid** needs a data subscription or API key; everything else could be done with free data.

## Next up

- **TradingView drawing importer.** Read a saved TradingView chart layout and bring its drawings across, so moving over does not mean redrawing everything.
- **Background alerts.** The server now runs all the time; move alerts into it so they fire with the browser closed, and send them to a phone through a free service such as ntfy or a Telegram bot.
- **Crowd and order-book features in the model.** The live log already records the chart; adding funding, open interest, long/short share and order-book walls to each call would let the model learn from them once a few months have been logged (their free history only covers about 30 days).
- **Per-market models.** Train separately for crypto, stocks and FX once each has enough live calls, and adopt each only where it beats chance.
- **Options positioning (free).** Deribit's public API gives put/call ratios, implied volatility and max-pain levels for BTC and ETH options.
- **Coinbase premium (free).** The gap between the Coinbase and Binance price, a common read on US buying demand.

## Charting

- Multi-chart layouts: two or four charts side by side, optionally linked by symbol or crosshair.
- Bar replay: step through history one bar at a time to practise.
- Drawing templates: save a colour and style set and apply it in one click.
- Drawing folders and search for symbols with hundreds of drawings.
- Pine-like custom indicators written in a small scripting language.
- Compare mode: overlay a second symbol on the same price scale.

## Market context

- Earnings dates for stocks, marked on the chart. Yahoo's calendar endpoint now needs a session cookie, so this needs a more robust free source.
- Next week's economic calendar. The current free feed only covers the current week.
- Order book heatmap: how the walls have moved over time, not just where they are now. Needs the app to record depth history.
- Stablecoin supply and exchange flows (on-chain; free sources are limited).
- **Paid:** on-chain metrics such as exchange balances and realised price (Glassnode, CryptoQuant).
- **Paid:** ETF flows, whale alerts and news sentiment.
- **Paid:** real-time stock and index data without exchange delay.

## Sharing and setup

- One-click start: a desktop app wrapper or a launcher script, so non-developers do not need a terminal.
- Optional sync of drawings between computers through a folder the user chooses.
- Mobile-friendly layout.
