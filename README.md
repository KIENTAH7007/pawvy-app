# Part 3e - Invoices CSV: repeat invoice details on every line

OTCM asked that every line of an invoice carries the invoice number, customer,
invoice date, due date and currency (not only the first line).

Changed files (complete files, copy over the same paths):
- server/routes/otcm.js        (Invoices CSV now fills those columns on every row)
- client/src/pages/MonthEnd.jsx (the note on the Month-End page now says so)

Credit memos and Payments CSVs are unchanged (credit memo rows were already complete).

## 1. Put on staging
```
cd pawvy-app
git checkout staging
git pull
git merge main
# copy the two files from the "files" folder of this zip over the same paths
git add -A
git commit -m "Invoices CSV: repeat invoice details on every line (OTCM)"
git push origin staging
```
Check on staging: Month-End Files, pick a month with a multi-line invoice, download
"1 Invoices", every row should show the invoice number, customer, dates and currency.

## 2. Merge to main (after staging looks right)
```
git checkout main
git pull
git merge staging
git push origin main
```

"For OTCM" folder: an updated sample Invoices CSV (November 2026 sample data) you can send back to OTCM.
