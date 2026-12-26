# Pawvy App - Part 3b (Expense Claims: add as you spend, tick, generate; phone page)

Build this on top of Part 3 (apply Part 2b, then Part 3, then this). 6 files, all complete files (not diffs). Nothing was pushed by me.

## What changed
1. Expense Claims screen: no more choosing a period first. Top box "Not claimed yet" lists every expense waiting to be claimed. Tick the ones you want (or "Select all") and click "Generate claim". The claim is created at once as Submitted, with its period taken from the dates of the ticked items, and the downloads are ready (PDF with receipts, Excel, ZIP).
2. Below it, "Claims" shows only claims waiting for reimbursement. When you mark one reimbursed it disappears from the list; tick "Show reimbursed" to see them again (nothing is deleted).
3. "Cancel this claim" (not reimbursed only) puts all its expenses back in the unclaimed list. Expenses inside a claim cannot be edited or deleted until then. You can rename a claim (Edit title).
4. Phone page: open /add-expense on your phone (same address as the app, add /add-expense; log in with the PIN as usual, the login lasts until the end of the day). Big buttons: amount (SGD or MYR), category, what it was for, supplier, date, and "Take photo / choose file" for the receipt. Photos are shrunk on the phone before upload. Each saved expense appears in "Not claimed yet" with its photo as the receipt. The page lists the latest items waiting to be claimed.
5. The desktop "Add expense" button uses the same form.

Claims you already made with Part 3 stay as they are (their lines show inside them). Nothing is changed in the database structure (unclaimed expenses are lines with claim_id 0).

## Step 1 - STAGING
```
cd pawvy-app
git checkout staging
git pull
git merge main
```
Unzip over the repo folder, then:
```
git add -A
git commit -m "Part 3b: unclaimed expenses, generate claim from ticked items, phone entry page"
git push origin staging
```

## Step 2 - after checking staging, MAIN
```
git checkout main
git pull
git merge staging
git push origin main
```

## Suggested checks on staging
- On your phone: open /add-expense, add one expense with a real photo of a receipt, one in MYR and one in SGD.
- On the computer: Expense Claims, tick them, Generate claim, download the PDF (summary, then receipt pages), then mark reimbursed and check it disappears from the list and returns with "Show reimbursed".
- Cancel a test claim and check the expenses come back.

## Tested / not tested
Tested on a clean copy (npm install, build): 27 backend checks for the new flow (add, edit, delete, MYR conversion at the item's own date, photo/PDF receipts, generate, warning for missing receipts, claimed items locked and not claimable twice, cancel, cancel refused when reimbursed), 27 browser checks (phone-size page with a 12 MP-size photo shrunk to about 15 KB in the test, save, validation, desktop tick/generate/download/cancel/reimburse/hide), and all earlier suites again (Part 2, 2b, 3), all passing.
Not tested: a real phone camera (the test attaches a file; on a real phone the button opens the camera, and "files" gives PDFs and the gallery); real mobile-data upload speed; your real staging data and the Railway bucket.

## Things to know
- The phone page needs a signal to save (no offline queue). If a save fails it keeps what you typed and shows an error.
- A cancelled claim's number can be used again by the next claim.
- The phone login lasts until the end of the day (the app's normal rule), so enter the PIN once per day.
