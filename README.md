# Pawvy App - Part 2 (Sales Ledger, events, Month-End reminder and Monthly Sales Pack)

Built on main at 7fa8c60 ("Customer credits and rebates reduce profit in P&L and Dashboard").
17 files, all complete files (not diffs). Nothing was pushed by me.

## What is in it
1. Sales Ledger: pick-any Brand and Partner filters; Columns chooser (remembered in the browser); Export Excel / Export PDF of exactly the rows and columns on screen; new "Invoice # / Paid" column plus optional Event, Payment method and Unit cost columns.
2. Event Sale screen: Event name (required for the "Event Sale" channel) and "Paid by" (PayNow, cash, card...) saved on each sale; both stay filled for the next sale.
3. Operating Costs: optional Event name and "Paid by" (the company / KT personally).
4. New "Event Report" page: summary, how it was collected, event costs with who paid, expected transfer, transfer record, Sales Ledger lines as an appendix. PDF and Excel.
5. Month-End Files: new tab "Monthly Sales Pack (your own check)" with opening / issued / received / closing unpaid, bank tick-off per payment, Excel and PDF. The Month-End Files tab turns amber with a dot from the 1st of each month until the previous month's zip is downloaded (shared by the team).
6. Credit descriptions: "What is this credit for?" is required on every credit line and on the SOA "Manual CN override" (new text box). Saved text goes on the SOA and into the credit memo CSV.
7. OTCM files: no 0.00 payment rows (invoice fully covered by a credit memo); descriptions are plain text (no dots/dashes that Excel shows as garbage).

New database columns are added automatically on startup (sales.event_name, sales.pay_method, operating_costs.paid_by / event_name, payments.bank_ticked, a small event_transfers table). Nothing existing is changed or removed.

## Step 1 - put it on STAGING
```
cd pawvy-app
git checkout staging
git pull
git merge main
```
Unzip this package over the repo folder (it keeps the same folder paths, so files land in client/src/... and server/...), then:
```
git add -A
git commit -m "Part 2: Sales Ledger filters/columns/export, event report, Month-End reminder and Monthly Sales Pack, required credit descriptions"
git push origin staging
```

## Step 2 - after you have checked staging, merge to MAIN
```
git checkout main
git pull
git merge staging
git push origin main
```

## Suggested checks on staging
- Sales Ledger: pick two brands, untick Profit under Columns, Export Excel and PDF: same rows and columns as the screen.
- Event Sale: record one sale as "Pet Expo TEST" (Cash). Add a cost under Operating Costs for "Pet Expo TEST" with Paid by KT personally. Open Event Report, enter the transfer, export PDF. Then void the test sale and delete the test cost.
- Month-End Files > Monthly Sales Pack: pick last month, confirm "Ties out", tick one payment.
- Invoices > Generate SOA with a Manual CN: the "What is this credit note for?" box must be filled in before the button works.

## Tested / not tested
Tested on a clean copy of main (fresh clone, npm install, build): 33 + 34 backend checks (events, costs, report numbers, exports, filters, Ops PIN refused, monthly pack arithmetic and tie-out, bank tick, credit rules, OTCM CSV changes), 8 reminder-date checks with a pretend clock (including 1 Jan / 1 Feb behaviour), and 22 + 22 + 17 browser checks (ledger filters/columns/export, event report, costs form, Event Sale rules, pack tick-off, reminder highlight and clearing, every page loads with no console errors).
Not tested: your real staging data and Railway bucket; the reminder against the real calendar (the date rule was tested with a pretend clock, the screen highlight with a faked reply); phone-size layouts of the new screens; Excel/PDF files were opened by script and the PDFs looked at, not opened in Excel itself.

## Things to know
- The reminder starts after November 2026, so the first reminder is on 1 Jan 2027 (for December).
- Older event sales have no payment method; they show as "Not recorded" in the report.
- "Sale lines" in the report are Ledger rows (one per product line), not customer baskets.
- The discount line in the event report also includes any card/processing fee typed on the Event Sale screen, because the app stores both together.
- Ledger export is Master PIN only (the Ops login cannot open it).
