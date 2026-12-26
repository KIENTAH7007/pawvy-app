# Pawvy App – Payment records and month-end files for OTCM

Based on main at commit 30a3175 ("Invoices & Docs: add Mkt column").
Complete files, not diffs. Copy them into the repo keeping the same folders.

## What this adds
- Clicking **Unpaid** on an invoice or SOA opens a **Record payment** pop-up (full amount only): date and time to the second (Singapore time), method, reference, note, optional proof upload, and a tick-list of the same customer's other unpaid invoices paid by the same transfer.
- Clicking **Paid** shows the payment details, with **Mark as unpaid** (the payment record is kept as voided).
- New page **Month-End Files**: invoices and credit memos CSV in OTCM's QuickBooks templates, plus a payments CSV, one month at a time, as a zip or single files.
- New private route for uploaded proofs (needs the PIN). New tables `payments` and `attachments` are created automatically on start-up; nothing existing is changed or removed.
- Side fix: the old Paid button stamped a UTC date (a day early before 8am SGT); it now uses the Singapore date.

## Files (12)
client/src/App.jsx, client/src/api.js, client/src/pages/Invoices.jsx, client/src/pages/MonthEnd.jsx, client/src/components/PaymentModals.jsx,
server/database.js, server/index.js, server/routes/invoices.js, server/routes/otcm.js, server/routes/attachments.js, server/lib/attachments.js, server/lib/soaAllocation.js

## 1. Staging first
```
git checkout staging
git pull
git merge main
# copy the files from this zip into the repo, same folders
git add -A
git commit -m "Payment records (record payment pop-up) and Month-End Files for OTCM"
git push origin staging
```
Check on staging: Invoices & Docs → click Unpaid → fill in → Record payment; click Paid to see details; open Month-End Files and download the zip.

## 2. Merge to main (after checking staging)
```
git checkout main
git pull
git merge staging
git push origin main
```
