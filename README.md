# Chartdesk

A charting workstation that runs on your own computer. Draw as much as you like: there is no limit on drawings, no account, and everything is saved as plain files on your machine.

![Chartdesk with the live outlook open](docs/screenshots/outlook.png)

## What you get

- **Unlimited drawings.** Trend lines, rays, horizontal levels with price tags, channels, Fibonacci retracements, rectangles, circles, triangles, brush, text notes, a measuring tool and long/short position boxes. Drawings are saved per symbol and show on every timeframe.
- **Live outlook.** Chartdesk reads the chart for you, finds the floors and ceilings where price has turned before, and says in plain English where price is and where it is likely to stop next. It counts your own lines too, and recalculates as the price moves.
- **Free data, no sign-up.** Crypto streams live from Binance. Stocks, indices, FX and futures come from Yahoo Finance and refresh every 10 seconds.
- **The usual chart tools.** Ten timeframes from 1 minute to 1 month, candles, hollow candles, bars and line charts, log and percent scales, 23 indicators, a watchlist with live prices, light and dark themes, and chart image export.

| Drawing tools | Symbol search | Light theme |
| --- | --- | --- |
| ![Drawings panel and style bar](docs/screenshots/drawings.png) | ![Symbol search](docs/screenshots/search.png) | ![Light theme](docs/screenshots/light.png) |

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
- **Outlook:** the banner at the top right of the chart gives the one-line takeaway. Click it for the full explanation and the list of levels around the current price. The Outlook button above the chart turns it on and off.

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

The outlook is a mechanical read of the chart. It works out direction from three things: the recent average price against the longer-term average, whether swings are stepping up or down, and momentum. The "next stop" is the nearest floor or ceiling in that direction, and the time estimate assumes the recent pace continues.

It describes the pattern so far. It has not been back-tested, patterns break, and nothing in Chartdesk is financial advice.

## Where your data lives

Everything stays on your computer, in the `data` folder next to the app.

| Path | Contents |
| --- | --- |
| `data/drawings/` | One JSON file per symbol |
| `data/state.json` | Watchlist, layout and settings |
| `data/backups/` | A dated snapshot from each day the app starts (30 kept) |

To keep the data somewhere else, for example a synced folder, run `CHARTDESK_DATA=/path/to/folder npm start`. The menu at the top right exports everything to one file and imports it back, which is also how you move drawings between computers.

## Good to know

- Market data comes from public endpoints that Binance and Yahoo Finance do not guarantee. Stock and index prices may be delayed by the exchange, and either feed can change or stop without notice.
- The app listens on `localhost` only, so it is not reachable from other devices on your network.
- Chartdesk is for personal use.

## Built with

[KLineChart](https://github.com/klinecharts/KLineChart) (Apache 2.0), [Vite](https://vite.dev), [Express](https://expressjs.com) and TypeScript.
