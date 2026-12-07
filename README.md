# Pawvy App - MY consignment and overseas checkout guard

## What changed
1. **Consignment for MY partners** (SG partners behave exactly as before)
   - Place Stock: consign price pre-fills from the product's **Wholesale (RM)** price when the partner is MY. Header shows "Consign Price (RM)" and "Unit Cost (SGD)".
   - Stock count: sales rows + invoice are created with market MY, currency MYR and the day's FX rate. Needs an RM rate set under Settings -> Exchange rate; if none, the count stops with a clear message and nothing is half-saved.
   - Screen/Statement PDF show RM (Price (RM), Value (RM), "* Price is in RM", RM totals). Currency code stays MYR in the database.
2. **Overseas checkout guard** (server side): checkout rejects a non-Singapore `shipping_country` with a friendly message. A missing country is treated as Singapore, so deploying this zip BEFORE the website zip is safe.

## Files (complete, replace as-is)
- server/routes/consignment.js
- server/routes/checkout.js
- client/src/pages/Consignment.jsx

## Staging
```
git checkout staging
git pull
git merge main
# copy the three files from this zip into the repo, same paths
git add server/routes/consignment.js server/routes/checkout.js client/src/pages/Consignment.jsx
git commit -m "MY consignment (RM wholesale price, MYR invoices/statement) + overseas checkout guard"
git push origin staging
```

## Merge to main (after you have checked staging)
```
git checkout main
git pull
git merge staging
git push origin main
```

## Before first MY stock count
Set an RM-per-SGD rate under Settings -> Exchange rate, and make sure the products have Wholesale (RM) prices.
