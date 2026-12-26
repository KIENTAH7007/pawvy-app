# Pawvy App - Part 2b (POS event name, event list filters, bank tick, branded PDFs)

Built on the STAGING branch as it is now (commit 9d487aa, which already has Part 2). Main is still at 7fa8c60, so the final merge to main brings Part 2 and Part 2b together.
15 files, all complete files (not diffs). Nothing was pushed by me.

## What is in it
1. POS event mode: a new "Event" button at the top of the POS asks for the OWNER PIN, then the event name. While an event is on, every till shows "Event: <name>", staff must tap how the customer paid (PayNow, Touch 'n Go, Cash, Card) before "Thank you!", and each sale goes into the Sales Ledger with the event name and method by itself (channel Event Sale). Tap the badge, enter the PIN, "End event" to go back to normal. Works on /pos and /pos/my. The PIN is checked on the server, is never kept on the device, and shares the same wrong-PIN lock-out as the login. The event name is stored on the server, never taken from the screen. When no event is on, the POS behaves exactly as before.
2. Event Report list: Year filter (this year by default, "All years" available), name search, Status filter, and a tag on each event: Transfer pending / Transferred / Check difference. Events are never deleted.
3. Record payment pop-up: new "Seen in bank statement" tick box, ticked by default. It ticks the payment in the Monthly Sales Pack automatically; untick it if you record before checking the bank. You can still change it in the Pack.
4. Branding: Event Report, Sales Ledger export and Monthly Sales Pack PDFs now use the invoice look (navy header band with the Pawvy logo, title and date in orange, From block with company details and UEN, orange bar at the foot). The Excel files get the navy title band. The Sales Ledger and Event Report PDFs have no From block (the Event Report shows the company name under the event name instead); the Monthly Sales Pack keeps it. In the Event Report PDF the summary text is larger and the appendices always start on a new page after the summary. The company is called "Pawvy SEA Pte Ltd" everywhere.

New database table: app_meta (key/value), created automatically on startup. Nothing existing is changed or removed.

## Step 1 - put it on STAGING
```
cd pawvy-app
git checkout staging
git pull
git merge main
```
Unzip this package over the repo folder (same folder paths), then:
```
git add -A
git commit -m "Part 2b: POS event name and payment method, event list filters, bank tick in Record payment, branded PDFs"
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
- Open /pos on a phone: Event > owner PIN > "Pet Expo TEST". Sell one item, tap a payment method, then check Sales Ledger (Event column, Pay method column) and Event Report. Then End event on the POS and void the test sale.
- Try a wrong PIN on the Event pop-up: it must refuse.
- Invoices & Docs > Record payment: "Seen in bank statement" is ticked; check the payment shows ticked in Month-End Files > Monthly Sales Pack.
- Export the Event Report, Sales Ledger and Monthly Sales Pack as PDF and look at the header and footer.

## Tested / not tested
Tested on a clean copy of staging (npm install, build of app and POS): 27 backend checks for part 2b (event set/end with PIN, wrong and missing PIN, lock-out after repeated wrong PINs, payment buttons shown only during an event, PayNow default, sale carries the server's event name, status tags, PDFs), 12 checks for the monthly pack including a November invoice paid in December (shows in December section B with the bank tick on, opening / received / closing tie, stays out of November), 22 browser checks (POS on phone size, second till and /pos/my, event list filters, tick box), and the earlier Part 2 suites again (33 + 34 + 8 + 22 + 22 + 17), all passing.
Not tested: your real staging data and Railway; a real phone or tablet at an event; the PDFs in a real printer or Excel (PDFs were looked at as images, Excel files opened by script only); a real second till on Wi-Fi (tills pick up a started or ended event within a minute, or on refresh).

## Things to know
- Another till can take up to a minute to show a newly started or ended event (or refresh the page).
- If a sale is rung up while the event is on, it is saved under that event even if the till screen had not refreshed yet; the till then shows a message asking for the payment method.
