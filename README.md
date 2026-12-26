# Pawvy App - Part 3 (Expense Claims with receipts)

Build this on top of Part 2b (it uses the same database.js and index.js, so apply Part 2b first).
8 files, all complete files (not diffs). Nothing was pushed by me.

## What is in it
New menu item "Expense Claims" (under Documents). Record only, no approval step.
1. Claims: one claim per quarter or half-year (the title and period default to the current quarter). A claim can mix Singapore and Malaysia lines. Status: Draft, Submitted, Reimbursed. List with year, status and search.
2. Lines: date, category, what it was for, supplier, amount, paid in SGD or RM, and one or more receipts (photo or PDF; on a phone it opens the camera or library). RM lines are converted to SGD with the exchange rate of the receipt date (Settings, Exchange rate); the rate used is shown on the line and kept if you later edit the amount.
3. Submit: warns if a line has no receipt (you can still submit). Submitted and Reimbursed claims are locked; "Reopen to edit" brings a Submitted claim back to Draft.
4. Mark reimbursed: date, time, amount (SGD) and bank reference. It warns if the amount differs from the claim total. "Undo reimbursed" is there if you made a mistake.
5. Claim pack (three downloads): PDF (summary first, then each receipt on its own page, Pawvy header and footer, no blank signature or declaration block), Lines Excel (one row per line with a total formula and category totals), Receipts ZIP (original files named by line number and date).
6. Event costs you paid personally are NOT claimed here: they are already taken off the event transfer (a reminder is on the page).

New database tables (created automatically): expense_claims, expense_claim_lines, expense_claim_receipts. Nothing existing is changed.
New package: pdf-lib (used to put PDF and photo receipts into the claim PDF). It is in package.json and package-lock.json, so Railway installs it on deploy. If you test locally, run `npm install` in the pawvy-app folder first.

## Step 1 - put it on STAGING
```
cd pawvy-app
git checkout staging
git pull
git merge main
```
Unzip this package over the repo folder (same folder paths), then:
```
npm install
git add -A
git commit -m "Part 3: expense claims with receipts and claim pack"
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
- Expense Claims > New claim, add one SG line with a photo receipt and one RM line with a PDF receipt. Check the RM line shows the exchange rate and SGD value.
- Download all three pack files. Open the PDF: summary page then one page per receipt.
- Submit, try to add a line (locked), Reopen, Submit again, Mark reimbursed. Then delete the test claim: Undo reimbursed, Reopen, "Delete this draft claim".
- Test with a real phone photo and a real PDF receipt from a supplier.

## Tested / not tested
Tested on a clean copy (npm install, build): 31 backend checks (create, line rules, SGD conversion at each line's own date, photo and PDF receipts incl. a bad file refusing the whole line, locks, submit warning, reimburse and undo, three downloads, ZIP names, numbering, Ops PIN refused), 21 browser checks (full flow on screen incl. downloads, phone-size detail), and all earlier suites again (Part 2, 2b), all passing.
Not tested: your real staging data and Railway bucket (locally receipts are stored on disk, on Railway they go to the bucket as payment proofs already do); very large or multi-page real-world PDFs; the Excel and PDF files opened in Excel/Acrobat (PDFs were looked at as images); receipts with unusual formats (HEIC from some iPhones may need "Most compatible" camera setting, the app accepts JPG, PNG, WebP and PDF only).

## Things to know
- Blank pages inside a PDF receipt are skipped.
- A line's date cannot be in the future.
- The claim is made against "Pawvy SEA Pte Ltd" (printed on the PDF).
