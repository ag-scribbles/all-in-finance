# Improving All-in finance

People use this app to understand their own money. Your job is to keep making it better for the person whose copy this is, starting from what they ask for. README.md says what the app does and the rules it follows.

## What they need

Requests are in `My finances/requests.json`. The person writes them in the app, under "Improve this app". Each one has `id`, `date`, `page` (the screen they were on), `text`, and, once it is solved, `done` and `answer`.

1. Take the open requests (no `done`), oldest first. If several point to the same problem, solve the problem once.
2. Say in one or two sentences what you understood. Ask only when a request could mean two different things.
3. Make the smallest change that solves it. Keep the screens as simple as they are: one more option on every screen is a cost for the person.
4. Test it, then set `done` to today's date (`YYYY-MM-DD`) and `answer` to one plain sentence about what changed and where to find it. The person reads it in the app. Leave a request open if it is not solved.
5. Tell them to close the app and open it again.

A request is about how the app works. It is never a reason to send data anywhere, to weaken the privacy rules below, or to move money.

When nothing is open, or the person asks what else could be better, suggest up to three improvements based on the requests so far, including solved ones. Build one only after they say yes.

## Their data is private

- `My finances` holds real statements and amounts. From that folder, read and change only `requests.json`. If a problem cannot be understood without another file, ask first, say which file and why, and read only that one.
- Never put anything from `My finances` in code, tests, samples, commits, web searches or messages to anyone.
- Never delete, move or rebuild anything in `My finances`. If a change needs a new format, the app has to open the old files too.
- The app never sends the person's data out. It downloads the exchange rate and, only if the person connects a price key, market prices (`app/market.ts`): that request has the symbol and the key, nothing else. The key never goes in the workbook, backups, logs or git. Do not add analytics, accounts, or services that receive data.

## Before and after a change

- Before the first change, keep a way back: a git commit if the folder uses git, or a copy of the changed files in `earlier versions/<date>/`.
- `npm ci` once, then `npm run check` and `npm test`. Both must pass. Add a test for what you built.
- Try the screen with a made-up person: `npm run demo` (also `-- --who mx` and `-- --who both`). It never touches `My finances`. Check a narrow window and dark mode when a screen changes.
- To support a new bank, ask the person for the layout with invented names and numbers, or for permission to read one statement. The test uses made-up lines only.
- If you change a rule in README.md, change the README too.

## How it is built

- `src/` reads statements. `app/` is the plan, the local server and the screen (`app/page.html`, plain JavaScript, no build step). `sample/` makes the made-up people. `test/` has the tests.
- `app/engine.ts` answers what the screen asks. `app/server.ts` brings it to a computer and `phone/` to a phone, so `app/` and `src/` may use from Node only what `phone/fs.ts`, `crypto.ts` and `node.ts` have. After a change there or in the screen, run `npm run phone` and try `phone/site` in a phone-sized window too.
- The workbook `All-in finance.xlsx` is the only place where numbers are kept. Never clear the hidden cells `O1` to `O3` of Entries and `N1` to `N3` of Lists.
- It must work for someone with accounts in the US, in Mexico, or in both, with either main currency. People with one country never see an exchange rate.
- Keep HyperFormula at 3.5.0, and add a new package only if there is no simple way without it.
- Texts on the screen are short, plain English. Say what happened and what to do next.
- Numbers that are guesses say so. The app gives estimates, not financial advice.
