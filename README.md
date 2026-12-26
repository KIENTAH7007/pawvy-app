# Pawvy App – Customer credits in profit (P&L and Dashboard)

Goes on top of the Part 1 zip and the Month-end scrolling zip. Complete files, not diffs.
Copy them into the repo keeping the same folders.

## What this changes
Credits given to customers (returns, goodwill, promo support, the Vanillapup rebate) now reduce profit, in the month of the invoice or SOA that gives them.
- **Reports & P&L**: new line "− Customer Credits & Rebates" between Operating Costs and Inventory Write-offs, with a click-to-open list of every credit (date, customer, description, document number). Net Profit now takes it off. Gross Profit is unchanged. The Compare view has the same line.
- **Dashboard**: the Profit tile and the Monthly Profit Trend now take the credits off. The tile says how much was taken off.
- What counts: credit lines typed in on an invoice or an SOA, and the automatic rebate "Credit Note" on an SOA. What does not: the normal tier discount on an invoice, and the invoice lines an SOA lists.
- Markets: SG shows SGD, MY shows RM; All markets converts RM credits to SGD at the rate for the document date.
- Delete an invoice and its credit disappears from profit with it.
- No new tables. Nothing existing is changed or removed; with no credits the numbers are exactly what they were.

## Files (5)
server/lib/customerCredits.js (new), server/routes/reports.js, server/routes/sales.js, client/src/pages/Dashboard.jsx, client/src/pages/Reports.jsx

## 1. Staging first
```
git checkout staging
git pull
git merge main
# copy the files from this zip into the repo, same folders
git add -A
git commit -m "Customer credits and rebates reduce profit in P&L and Dashboard"
git push origin staging
```
Check on staging: Reports & P&L → From 01/10/2026, To 31/12/2026, SG → Run Report → open the Customer Credits & Rebates breakdown. It should total 307.60 for your five credits (4.39 + 146.70 + 43.83 + 60.26 + 52.42).
Only when it does, delete those five entries from Operating Costs (otherwise they count twice).

## 2. Merge to main (after checking staging)
```
git checkout main
git pull
git merge staging
git push origin main
```
