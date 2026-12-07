# Chartdesk

A charting workstation that runs on your own computer. Draw as much as you like: there is no limit on drawings, no account, and everything is saved as plain files on your machine.

It is also a looking-glass. Alongside price it shows what traders are doing, where the big orders sit, what other markets are doing and what news is coming, and it explains all of it in plain English.

![Chartdesk with the market-context layers and outlook open](docs/screenshots/looking-glass.png)

## What you get

- **Unlimited drawings.** Trend lines, rays, horizontal levels with price tags, channels, Fibonacci retracements, rectangles, circles, triangles, brush, text notes, a measuring tool and long/short position boxes. Drawings are saved per symbol and show on every timeframe.
- **Live outlook.** Chartdesk reads the chart for you, finds the floors and ceilings where price has turned before, and says in plain English where price is and where it is likely to stop next. It counts your own lines, the busiest traded prices and big order-book walls, and recalculates as the price moves.
- **A track record you can check.** The outlook replays itself on past bars and tells you how often its calls came true compared with a coin flip. It also logs every live call so you can see how it does from here on.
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

### How reliable is it?

Check the **How reliable has this been?** section for the chart you are on. It replays the outlook on up to about 60 points in the loaded history, using only the bars that existed at each point, and counts how often price reached the next stop before the "wrong if" level. It then compares that with a coin flip: a random walk with the same distances to target and to the "wrong if" level.

Expect it to vary by market and timeframe, and to often be no better than chance. When it is not clearly better than chance on a chart, treat the outlook there as a map of nearby levels rather than a forecast. Nothing in Chartdesk is financial advice.

## Where your data lives

Everything stays on your computer, in the `data` folder next to the app.

| Path | Contents |
| --- | --- |
| `data/drawings/` | One JSON file per symbol |
| `data/state.json` | Watchlist, layout and settings |
| `data/backups/` | A dated snapshot from each day the app starts (30 kept) |
| `data/calls.json` | Every live outlook call, used for the track record |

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
- Alerts, the live outlook and all refreshing run in the browser tab, so keep Chartdesk open for them to work.
- The app listens on `localhost` only, so it is not reachable from other devices on your network.
- Chartdesk is for personal use.

## Built with

[KLineChart](https://github.com/klinecharts/KLineChart) (Apache 2.0), [Vite](https://vite.dev), [Express](https://expressjs.com) and TypeScript.
