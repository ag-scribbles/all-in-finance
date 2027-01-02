# All-in finance

Upload your bank statements. The app puts each one in the folder of its month, works out your pay, bills and spending, and makes a plan for your year: what you can spend this week, how to pay your cards, and when you reach your goals.

It runs on your own computer or phone. Your statements are never sent anywhere, and it never asks for a bank password. With accounts in both countries, it downloads the public dollar to peso rate once a day. Market prices for your investments are optional, and only the symbols are asked for.

## On an iPhone or Android phone

Open **https://ag-scribbles.github.io/all-in-finance/** and add it to your Home Screen:

- iPhone: in Safari, press Share, then Add to Home Screen. Open it from there before you add statements, because the app on the Home Screen keeps its own data.
- Android: in Chrome, open the menu, then Add to Home screen or Install app.

It works without internet after the first time. The web page only delivers the app. Your statements and your plan stay on the phone, so if you delete the app or lose the phone, they are gone: press **Your data**, then Save a backup, now and then. The backup is not encrypted, so keep it private.

The phone and the computer do not update each other. To move from one to the other, save a backup in one and restore it in the other. Restoring replaces what was there.

## Open it on a computer

1. Install [Node.js](https://nodejs.org/en/download) 22.18 or newer (on a Mac with Homebrew: `brew install node`).
2. Double-click `All-in finance.command` on a Mac, or `All-in finance.bat` on Windows. The first time it downloads its parts, so it needs internet. If a Mac says it cannot check the file, right-click it and pick Open.
3. Follow the three steps on the screen: about you, your statements, check your plan. The last one shows what your statements say in a few lines, each one with "Change", and then asks only what they do not say, such as what you owe on a loan or the money you have today. Without statements, it has five short parts to fill in. The interest of a card comes from its statement, also when the bank prints it as a picture. If no statement says it, "I do not know it" fills in an average for the country, marked as an estimate (United States 22.4%, Federal Reserve, August 2026; Mexico 51%, Banco de México, February 2026; new car loans in the United States 7.5%, Federal Reserve, August 2026).

From a terminal: `npm ci`, then `npm start`. To see it with a made-up person first: `npm run demo` (or `npm run demo -- --who mx`, `--who both`).

The Windows file has not been tried on a real Windows computer yet.

## Your files

Everything about you is in the folder `My finances`, next to this file:

- `statements/2026/12 - December/…`: your statements, by the month they closed in.
- `All-in finance.xlsx`: your plan and your entries. You can type in it too. Close Excel before you go back to the app.
- `setup.json` and `settings.json`: what you confirmed in the setup.
- `requests.json`: what you asked to improve.
- `reports/`: a weekly report and a list of every transaction.
- `data/before restore.zip`: what was there before the last backup you restored.
- `data/backups/`: copies of the workbook, one for each day it changed and one before each change of plan.

To share the app, copy this folder **without** `My finances`. To start again, move `My finances` somewhere else. To keep your files in another place: `npm start -- --root /path/to/folder`.

## Which statements it reads

- Recognized by themselves (PDF): Chase, Banamex, BBVA Mexico, American Express Mexico, Nu Mexico (account and credit card), Infonavit. The Nu account counts its "Cajitas" as part of the account, so moving money in or out of one is not income or spending.
- Any other bank: the app asks once whose the file is, and remembers. OFX, QFX and CSV downloads are the most reliable. PDFs of other banks are read by their layout, and the app compares the result with the balances printed on the statement when it finds them.
- Scanned PDFs and PDFs with a password cannot be read. The app says so and does not keep them.

It knows US dollars and Mexican pesos, in English.

## From a screenshot

Screenshots of your bank app work too: drop them in the same place, or press "Use a screenshot" next to your bank balance. The app reads the text of the picture on this device. Nothing is saved until you check it, and the pictures are not kept.

**A list of transactions** is read like a statement: the day, the store, the amount, and a category for each one. The app works out which account or card paid, and says how it knows: the number on the screen, the name of the card, or payments that are on that account already. If it is not sure, it asks you, and it remembers the answer when the picture shows a number (`data/screenshots.json`). What is in the app already is not added again. If you typed a purchase without an account, the app adds the account to it. When the real statement arrives, its lines are joined to these, so nothing counts twice.

**A balance** updates the money in the bank, what you owe, or what you own. For Mexican cards that show a credit limit, what you owe is the limit minus the available credit, because their balance is only the open period.

Bills, due dates and installments still come from statements. The code is in `app/activity.ts` (transactions) and `app/screens.ts` (balances).

## Rules it follows

- A purchase counts when you make it. Card payments and transfers between your own accounts are not spending.
- Rent, bills and loans have their own line in the plan. Everything else counts toward the weekly limit, which goes from Monday to Sunday. What is left over carries to the next week.
- Cards: every card gets its minimum, and what the bank can spare goes to the one with the highest interest. The balance never goes under the limit you choose, unless the minimums alone do that.
- Emergency savings are six months of costs, without card payments. You can change it.
- What you type and what a statement says are matched, so nothing counts twice. When it is not sure, it asks.
- The categories come from `rules.json`. Copy it into `My finances` to have your own.
- From December 15, a new plan is for the next year.

The plan and the projections are estimates, not financial advice.

## Balances, stores and subscriptions

- **Every new expense moves the totals.** With a card it adds to what you owe in Debts, to the next bill and to the net worth. With a bank account it comes off "In the bank" and the net worth. Changing or removing it takes it back. Pick what you paid with: an entry without a card or account changes no balance.
- **"In the bank" shows each debit account.** Press "Update balance" and type what each one has. Purchases and payments then come out of the account they name. What has no account shows as "No account chosen". Money moved between your own accounts shows at the next update. A screenshot of your bank app fills in the accounts it shows, and keeps the others.
- **Where your money goes:** in History, everything you spent in a month in three parts, with the percentage of each: Fixed (rent, bills, insurance, groceries, gas, health), Wants (eating out, shopping, travel, subscriptions and the rest) and Debt (house and car loans, interest and credit cards). Press a category to see its entries, or to count it in another part; the app remembers it. Credit cards count as debt when you pay them: all that you paid to your cards is in Debt, and what you bought with them is listed there without being added again. "What you bought" changes it: each purchase counts by its category, and Debt keeps only what you paid above those purchases.
- **Debit cards and bank accounts:** pick the account in "Paid with", and the purchase leaves that account and the bank total at once, in every screen. Purchases with a credit card leave the bank when you pay the card. If the date is the day of your last balance, or before it, the app asks whether that balance already counts the purchase. In History, **Change** corrects the account, or that answer, later.
- **Extra money raises what you can spend:** income above what your plan expects, such as a paycheck that came in higher or a prize, is added to the spending limit of the week when you got it. What you do not use moves to the next week, like any leftover, and it covers days below zero first. A bonus or a stock sale is not added. **Change** in History turns it on or off for each one.
- **Money that comes once:** in Plan, turn on a bonus, company shares that vest (RSUs) or a stock sale, and the plan, the cash forecast and the projections count it. **Change** sets its amount, after taxes, and the day. Shares that vest count as sold that day, and they are not repeated in the years after.
- **The totals in History end at your bank balance.** What the bank had when the month began, plus what came in, less what went out, is what it has now. Card payments and transfer fees count there. Purchases on a credit card count when you pay the card. What left the bank with no entry has its own line. The start of a month comes from your statements, or from the last balance you typed before it. Without either, History shows income and spending only.
- "Update balance" and "What you owe now" start again from the number you type. The three-month cash chart still starts from the last balance you checked, because your normal living costs are in it already.
- **Pay:** in Today, next to Spent and Earned. Pick the card, loan or installment you paid, the account and the amount. You see each balance before and after, and Pay changes them all at once: the bank, what you owe, the installment and the payment you had planned. On a loan, the interest of that month does not lower what you owe. "Take it off" lowers the planned payment by what you paid already. "Next payment" on an installment counts one part less, and "All of it" removes it from Installments. Ticking a debt in Coming up opens the same window. To take a payment back, press Undo, or remove its entry in History. The code is `payEdits` in `app/model.ts`.
- **Money that leaves the bank is spending.** When you save a lower bank balance, typed or from a screenshot, what no entry explains is added as "Paid or transferred". Today asks if it paid a card. Then it lowers what you owe, can tick the payment you had planned, and is not spending. "It paid a card" is also under "Change" on any entry. When a statement or a screenshot brings the real payments of those days, they take the place of that amount, so nothing counts twice. Transfers between your own accounts do not count.
- A payment that the card's own list shows lowers what you owe, once, also when you marked it in the app.
- An expense split in months is an installment only when the statement says so, or when you press "Add a plan".
- **Categories:** well-known stores are in `src/stores.ts`. A name it does not know stays in Other until you change it. Nothing is sent online. What you choose with "Change" wins and is remembered in `data/stores.json`. "Undo" on the message leaves the store alone.
- **Where your week went:** on Today, the categories with the most spending. On Monday and Tuesday it shows the week that ended.
- **Gauges:** Debts, Installments and Goals show progress like a speedometer: red when it starts, yellow from a third, green from two thirds. With 20% interest a year or more it stays red until it is paid off. A card that charges nothing itself, but has payment plans with a monthly fee or interest, shows the yearly cost of those plans and counts as high interest too. The cost comes from the first terms of the plan, tax included. Change `COSTLY` in `app/page.html` to use another rate.
- **Subscriptions:** the card each one is charged to, the next date, the day to cancel by, and the steps. The dates come from past charges. Press "I canceled it", and the app warns you if it charges again. It cannot cancel for you.
- **Loans and investments:** statements of a loan (a car loan such as Toyota Financial, a mortgage such as Infonavit) update what you owe and its interest. Statements of a retirement plan or a brokerage account update its balance, funds and shares. Use a PDF, or the list of positions as CSV, Excel, OFX or QFX. The app shows what it read and what changes, and saves nothing until you confirm it. Payments and trades inside these accounts are never added as spending. Each fund counts only when its shares times its price is the value next to it. If the statement gives no balance, upload a screenshot that shows it.
- **Your investments:** in Goals. Retirement and investment accounts follow the market at each day's close, and the goal "Retire at" moves with them. For each account give the symbol of the fund it holds, or a symbol and the number of shares, and the date of its last balance. An account can hold several funds: pick "Several", and mark the ones that keep their value, such as cash or a stable value fund. Each paycheck is split between them like the balance. If you do not know the fund, `SPY` follows the 500 largest US companies, and the result is an estimate. "Update balance" starts again from the number you type. The map shows every stock and fund with a price: the bigger the box, the more money is in it, and the color is its last day, red for down and green for up. If a paycheck put nothing in an account, select the amount under it in "Your investments" and then "It added nothing". The next paychecks still count. Anything with an amount in "Added each paycheck", such as what you save for a stock purchase plan, grows on each payday too.
- **What goes in each paycheck:** your salary, the percentage you put in before taxes, and the one your employer adds. Each payday it is added to the account and buys at that day's price. The paycheck in your plan does not change, because this money never reaches the bank.
- **Market prices:** off until you connect a free key from [Alpha Vantage](https://www.alphavantage.co/support/#api-key). Only the symbols and the key are sent, never an amount or a name. The key stays in `data/.prices-key` inside `My finances`, and it is not in the backups. Do not share that file. The free key allows 25 requests a day, for personal use. Each symbol is one request, and the app asks only when a newer close can exist. The phone version cannot get market prices: there the accounts move with your paychecks, and with the balances you type.

## Make it better for you

Click "Improve this app" at the top of any screen and write what you need. Requests stay in `My finances/requests.json`, on your computer. The app does not change itself: it makes a prompt from what you wrote, and you paste it into [Claude Code](https://claude.com/claude-code), opened in this folder. `CLAUDE.md` tells Claude how to work here: what to solve first, how to test, and to leave your statements and amounts alone. When a request is solved, the answer shows in the same window.

## For developers

- `src/` reads statements, `app/` is the plan and the screen (`page.html`), `sample/` makes the made-up people, `test/` has the tests.
- `phone/` puts the same app inside a web page: small stand-ins for the parts of Node it uses, files kept in the browser's database, and `offline.js` so it opens without internet. `npm run phone` makes it in `phone/site`. Each push to `main` tests and publishes it (`.github/workflows/phone.yml`).
- `npm test` runs the tests and `npm run check` checks the types.
- The workbook is the only place where numbers are kept. Hidden cells `O1` to `O3` of Entries and `N1` to `N3` of Lists hold what the app has to remember.

## License

Free software under the [GPLv3](LICENSE), without any warranty: anyone may use, change and share it, with its source code and under the same license. The workbook is calculated by [HyperFormula](https://hyperformula.handsontable.com), also under the GPLv3. The other parts (fflate, PDF.js, read-excel-file, Tesseract) are MIT or Apache 2.0.
