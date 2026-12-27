# All-in finance

Upload your bank statements. The app puts each one in the folder of its month, works out your pay, bills and spending, and makes a plan for your year: what you can spend this week, how to pay your cards, and when you reach your goals.

It runs on your own computer. Your statements are never sent anywhere, and it never asks for a bank password. With accounts in both countries, it downloads the public dollar to peso rate once a day, and nothing else.

## Open it

1. Install [Node.js](https://nodejs.org/en/download) 22.18 or newer (on a Mac with Homebrew: `brew install node`).
2. Double-click `All-in finance.command` on a Mac, or `All-in finance.bat` on Windows. The first time it downloads its parts, so it needs internet. If a Mac says it cannot check the file, right-click it and pick Open.
3. Follow the three steps on the screen: about you, your statements, check your plan.

From a terminal: `npm ci`, then `npm start`. To see it with a made-up person first: `npm run demo` (or `npm run demo -- --who mx`, `--who both`).

The Windows file has not been tried on a real Windows computer yet.

## Your files

Everything about you is in the folder `My finances`, next to this file:

- `statements/2026/12 - December/…`: your statements, by the month they closed in.
- `All-in finance.xlsx`: your plan and your entries. You can type in it too. Close Excel before you go back to the app.
- `setup.json` and `settings.json`: what you confirmed in the setup.
- `requests.json`: what you asked to improve.
- `reports/`: a weekly report and a list of every transaction.
- `data/backups/`: copies of the workbook, one for each day it changed and one before each change of plan.

To share the app, copy this folder **without** `My finances`. To start again, move `My finances` somewhere else. To keep your files in another place: `npm start -- --root /path/to/folder`.

## Which statements it reads

- Recognized by themselves (PDF): Chase, Banamex, BBVA Mexico, American Express Mexico, Infonavit.
- Any other bank: the app asks once whose the file is, and remembers. OFX, QFX and CSV downloads are the most reliable. PDFs of other banks are read by their layout, and the app compares the result with the balances printed on the statement when it finds them.
- Scanned PDFs and PDFs with a password cannot be read. The app says so and does not keep them.

It knows US dollars and Mexican pesos, in English.

## Rules it follows

- A purchase counts when you make it. Card payments and transfers between your own accounts are not spending.
- Rent, bills and loans have their own line in the plan. Everything else counts toward the weekly limit, which goes from Monday to Sunday. What is left over carries to the next week.
- Cards: every card gets its minimum, and what the bank can spare goes to the one with the highest interest. The balance never goes under the limit you choose, unless the minimums alone do that.
- Emergency savings are six months of costs, without card payments. You can change it.
- What you type and what a statement says are matched, so nothing counts twice. When it is not sure, it asks.
- The categories come from `rules.json`. Copy it into `My finances` to have your own.
- From December 15, a new plan is for the next year.

The plan and the projections are estimates, not financial advice.

## Make it better for you

Click "Improve this app" at the top of any screen and write what you need. Requests stay in `My finances/requests.json`, on your computer. The app does not change itself: it makes a prompt from what you wrote, and you paste it into [Claude Code](https://claude.com/claude-code), opened in this folder. `CLAUDE.md` tells Claude how to work here: what to solve first, how to test, and to leave your statements and amounts alone. When a request is solved, the answer shows in the same window.

## For developers

- `src/` reads statements, `app/` is the plan and the screen (`page.html`), `sample/` makes the made-up people, `test/` has the tests.
- `npm test` runs the tests and `npm run check` checks the types.
- The workbook is the only place where numbers are kept. Hidden cells `O1` to `O3` of Entries and `N1` to `N3` of Lists hold what the app has to remember.

## License of its parts

The workbook is calculated by [HyperFormula](https://hyperformula.handsontable.com), used under the GPLv3. If you give this app to others, the GPLv3 asks you to give them the source code under the same license, or you can buy a commercial license. The other parts (fflate, PDF.js, read-excel-file) are MIT or Apache 2.0.
