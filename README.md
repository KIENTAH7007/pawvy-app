# Pawvy App - Invoices Mkt column

## What changed
Invoices & Docs -> All Documents now has a **MKT** column (SG / MY badge, same style and colours as the Sales Ledger), placed right after Partner. Display only: no server, database or invoice/PDF changes.

## File (complete, replace as-is)
- client/src/pages/Invoices.jsx

## Staging
```
git checkout staging
git pull
git merge main
# copy client/src/pages/Invoices.jsx from this zip into the repo, same path
git add client/src/pages/Invoices.jsx
git commit -m "Invoices & Docs: add Mkt column"
git push origin staging
```

## Merge to main (after you have checked staging)
```
git checkout main
git pull
git merge staging
git push origin main
```
Note: staging also carries the MY consignment + overseas checkout guard + website changes you already tested, so merging staging to main ships those too.
