# Pawvy App — SOA credit note now based on prior-month invoices (Amount Due)

One file: server/routes/invoices.js (no database change, no env vars).

## What changes
1. The Vanillapup-style credit note for a month is now worked out on the partner's invoices dated in the PRIOR month: the sum of each invoice's Amount Due (so extra credit lines you added on an invoice are already deducted), excluding shipping charged. The tier (5% + 1% per $300 above $1,000, max 8%) runs on that figure.
   Example (Dec SOA, Vanillapup): 411.34 + 407.59 + 224.85 + 503.98 + 692.93 + 602.83 = 2,843.52 -> 8% -> 227.48 (was 240.00).
2. Fixed the "prior month" date range. It used to move the period end back one month with date arithmetic that slips on 30/31-day months (a 31 Dec period end became 1 Dec; a 30 Nov one became 30 Oct, so 31 Oct was missed). It now uses the exact first and last day of the previous month.
3. The preview and Generate SOA use the same calculation. The manual override box still works. SOAs already generated are not changed.

## STAGING
```
cd pawvy-app
git checkout staging
git pull
git merge main
# copy server/routes/invoices.js from this zip into the repo (replace)
git add server/routes/invoices.js
git commit -m "SOA credit note: base on prior-month invoice Amount Due (excl. shipping); fix prior-month range"
git push origin staging
```

## Then merge to MAIN
```
git checkout main
git pull
git merge staging
git push origin main
```
