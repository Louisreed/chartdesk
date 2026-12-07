# Chartdesk

A charting workstation that runs on your own computer. Draw as much as you like: there is no limit on drawings, no account, and everything is saved as plain files on your machine.

It is also a looking-glass. Alongside price it shows what traders are doing, where the big orders sit, what other markets are doing and what news is coming, and it explains all of it in plain English.

![Chartdesk with the market-context layers and outlook open](docs/screenshots/looking-glass.png)

## What you get

- **Unlimited drawings.** Trend lines, rays, horizontal levels with price tags, channels, Fibonacci retracements, rectangles, circles, triangles, brush, text notes, a measuring tool and long/short position boxes. Drawings are saved per symbol and show on every timeframe.
- **Live outlook.** Chartdesk reads the chart for you, finds the floors and ceilings where price has turned before, and says in plain English where price is and where it is likely to stop next. It counts your own lines, the busiest traded prices and big order-book walls, and recalculates as the price moves.
- **It learns from its own calls.** The server logs a call on every watched chart every few hours, checks later what price actually did, and retrains once a day. A new model is only used if it beats chance and the current model on recent data it never saw. Until one does, the outlook says so instead of guessing.
- **Every timeframe at a glance.** Hours, days, weeks and months are read side by side, with one sentence on whether they agree.
- **Market context.** Volume profile, liquidations, order-book walls, funding rates, open interest, long/short account share, aggressive buying versus selling and the crypto Fear & Greed index, each as a chart layer with a plain-English read.
- **Other markets and the news.** A Markets tab shows how the symbol moves with stocks, the dollar, rates, gold, oil and the VIX, plus this week's important economic releases. Big releases are marked on intraday charts.
- **Alerts.** Put a bell on any line to be told when price crosses it, or get told when the outlook changes its mind or a level is reached.
- **Free data, no sign-up.** Every feed is free and needs no account or API key. See [Data sources](#data-sources).
- **The usual chart tools.** Ten timeframes from 1 minute to 1 month, candles, hollow candles, bars and line charts, log and percent scales, 23 indicators, a watchlist with live prices, light and dark themes, and chart image export.

| Plain-English outlook | Other markets and news | Drawing tools |
| --- | --- | --- |
| ![Outlook panel](docs/screenshots/outlook.png) | ![Markets tab](docs/screenshots/markets.png) | ![Drawings panel and style bar](docs/screenshots/drawings.png) |

| Symbol search | Light theme |
| --- | --- |
| ![Symbol search](docs/screenshots/search.png) | ![Light theme](docs/screenshots/light.png) |

## Install and run

You need [Node.js](https://nodejs.org) version 20 or newer.

```bash
git clone https://github.com/Louisreed/chartdesk.git
cd chartdesk
npm install
npm start
```

Then open http://localhost:5180 in your browser. Leave the terminal window open while you use it; press `Ctrl+C` there to stop.

To use a different port, run `PORT=3000 npm start`.

### Keep it running in the background (macOS)

The learning loop only works while the server is on. To start Chartdesk at login and keep it running without a terminal window:

```bash
npm run service:install
```

To stop and remove it, run `npm run service:uninstall`. The server log is in `~/Library/Logs/Chartdesk.log`.

### Open it like a normal Mac app

```bash
npm run app:install
```

This builds `Chartdesk.app` into `/Applications` with its own icon, so you can open it from Launchpad, Spotlight or the Dock. It shows Chartdesk in its own window and starts the server if it is not already running. It needs the Xcode command line tools (`xcode-select --install`). Chart images and exports save to your Downloads folder. Run it again after moving the Chartdesk folder.

## Using it

- **Open a symbol:** just start typing, for example `BTC`, `AAPL`, `EURUSD` or `gold`.
- **Draw:** pick a tool from the left rail and click on the chart. The small arrow on a tool opens the rest of its group.
- **Edit a drawing:** click it to change colour, thickness or style. Right-click for duplicate, lock, hide and delete. Double-click a note or a horizontal line to edit its text.
- **Outlook:** the banner at the top right of the chart gives the one-line takeaway and the direction on each timeframe. Click it for the full explanation: what traders are doing, news that can move the price, how reliable the outlook has been, and the levels around the current price. The Outlook button above the chart turns it on and off.
- **Market context:** open **Indicators** and look under **Market context**. Volume profile works on everything; the rest use crypto futures data and appear on crypto pairs only.
- **Markets tab:** how the symbol has moved with other markets over the last 30 days, and the economic calendar for the currencies that matter to it.
- **Alerts:** the bell at the top right sets what you are told about. To alert on one line, right-click it and choose **Alert me when price crosses**, or use the bell in its style bar. Alerts appear in the app, as desktop notifications if you allow them, and with a short sound.

### Shortcuts

| Action | Keys |
| --- | --- |
| Open a symbol | start typing |
| Trend line, horizontal line, vertical line | `⌥T`, `⌥H`, `⌥V` |
| Fibonacci, rectangle, brush | `⌥F`, `⌥R`, `⌥B` |
| Note, measure, position | `⌥N`, `⌥M`, `⌥P` |
| Cancel a tool or deselect | `Esc` |
| Delete the selected drawing | `⌫` |
| Undo, redo | `⌘Z`, `⇧⌘Z` |

On Windows and Linux use `Alt` for `⌥` and `Ctrl` for `⌘`.

## About the outlook

The outlook is a mechanical read of the chart. It works out direction from three things: the recent average price against the longer-term average, whether swings are stepping up or down, and momentum. The "next stop" is the nearest level in that direction: a floor or ceiling where price has turned before, a trendline, the busiest traded price, a large order-book wall or one of your own lines. The time estimate assumes the recent pace continues.

Every call has a target and a "wrong if" level. The **chance odds** are how often a pure random walk would reach the target first, given those two distances. A forecast is only worth anything if it beats those odds.

### How it learns

1. **Logging.** Every hour the server makes a call in both directions on each chart in your watchlist (and any symbol you have drawn on), on the 1h, 4h and 1D timeframes. It saves what the chart looked like at the time: trend, swings, momentum, distances, what kind of level the target is, and more. Calls on fast charts are spaced at least four hours apart.
2. **Scoring.** On later runs it checks each open call against what price did: right if the target was reached first, wrong if the "wrong if" level was, timed out after three times the expected time.
3. **Training.** Once a day it replays years of history on the same charts, roughly 30,000 past calls, and adds the settled live calls, which count three times as much. It fits a simple model of which conditions led to the target being reached, starting from the chance odds.
4. **Testing.** The most recent 30% of each chart's calls are held back as unseen data, with a gap so no training call overlaps them. A new model is adopted only if, on that unseen data, it beats the chance odds, beats the model already in use, and its confident calls hit more often than chance said they would.
5. **Using it.** With an adopted model, the outlook scores both directions and shows the one with the clearest edge, with its odds ("got there first in 6 of 10 similar past cases, against 4 in 10 by chance"). If neither direction has an edge, it says **No clear read**. Without an adopted model it shows the plain trend read with the chance odds next to it.

Lines you draw count as targets too, and are tracked as their own kind, so the scoreboard shows whether your lines do better than the detected ones. In replays only lines that already existed at the time count, so lines drawn with hindsight never flatter the score.

Open **Learning scoreboard** from the menu at the top right to see the live record by chart, a weekly hit-rate chart, every training run and which kinds of target work.

### What to expect

The first training runs found nothing that reliably beats chance: on about 10,000 unseen calls the model was right 44% of the time where chance said 44%. That is a normal result for price-only signals, and the loop is built to keep saying so until the evidence changes. More live data, and the crowd and order-book readings once enough history has been logged, are the best hopes for a real edge. Nothing in Chartdesk is financial advice.

## Where your data lives

Everything stays on your computer, in the `data` folder next to the app.

| Path | Contents |
| --- | --- |
| `data/drawings/` | One JSON file per symbol |
| `data/state.json` | Watchlist, layout and settings |
| `data/backups/` | A dated snapshot from each day the app starts (30 kept) |
| `data/learn/live/` | Every live call the server made, with its features and outcome, one file per month |
| `data/learn/models/` | Every trained model with its test results, adopted or not |
| `data/learn/current.json` | The model in use, if one has been adopted |

To keep the data somewhere else, for example a synced folder, run `CHARTDESK_DATA=/path/to/folder npm start`. The menu at the top right exports everything to one file and imports it back, which is also how you move drawings between computers.

## Data sources

All free, public and keyless. None of them is guaranteed by its provider, and any of them can change or stop without notice.

| Data | Source | Refresh |
| --- | --- | --- |
| Crypto prices | Binance spot (live stream) | Every trade |
| Stocks, indices, FX, futures | Yahoo Finance (may be delayed by the exchange) | Every 10 seconds |
| Funding, open interest, long/short share, taker buy/sell | Binance futures (positioning history covers about 30 days) | Every minute |
| Liquidations | Binance futures (live stream) and OKX (recent history) | Live |
| Order book | Binance spot, top 5,000 levels each side | Every 5 seconds |
| Fear & Greed index | alternative.me | Every 30 minutes |
| Economic calendar | Forex Factory, current week only | Every hour |
| Cross-market prices | Yahoo Finance | Every 2 minutes |

## Good to know

- The crypto layers need a matching Binance USDT perpetual future. Smaller coins without one show no futures data.
- Alerts, the live outlook and all refreshing run in the browser tab, so keep Chartdesk open for them to work. Logging, scoring and training run in the server.
- Training uses about 30 seconds of CPU once a day. Set `CHARTDESK_LEARN=off` to turn the learning loop off, or run `npm run learn` to train by hand.
- The app listens on `localhost` only, so it is not reachable from other devices on your network.
- Chartdesk is for personal use.

## Built with

[KLineChart](https://github.com/klinecharts/KLineChart) (Apache 2.0), [Vite](https://vite.dev), [Express](https://expressjs.com) and TypeScript.
