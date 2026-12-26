# Pawvy App – Month-End Files: scroll through all rows

Goes on top of the Part 1 zip (Payment records and month-end files). Complete files, not diffs.
Copy them into the repo keeping the same folders.

## What this changes
- Month-End Files: each of the three tables (Invoices, Credit memos, Payments) now shows ALL rows of the month, not just the first 12. Each table scrolls inside its own box and the column headings stay in view while you scroll.
- Nothing else changes. The CSV and zip downloads are unchanged.

## Files (2)
client/src/pages/MonthEnd.jsx, server/routes/otcm.js

## 1. Staging first
```
git checkout staging
git pull
git merge main
# copy the files from this zip into the repo, same folders
git add -A
git commit -m "Month-End Files: show and scroll all rows"
git push origin staging
```
Check on staging: Month-End Files, pick a month with more than 12 invoices, scroll each table to the last row.

## 2. Merge to main (after checking staging)
```
git checkout main
git pull
git merge staging
git push origin main
```
