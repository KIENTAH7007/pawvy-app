# Pawvy App - Part 3d (claim PDF: reimbursement details moved to the header)

Apply after Part 3c. 1 complete file. Nothing was pushed by me.

What changed: on a reimbursed claim, the PDF's "Reimbursement" block could spill onto an almost empty second page. The same details (date and time, amount, bank reference, and any difference to the claim total) now show at the top right, under Status. The summary stays on one page for normal-sized claims. Nothing else changed.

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
git commit -m "Part 3d: reimbursement details in claim PDF header"
git push origin staging
```

## Step 2 - after checking staging, MAIN
```
git checkout main
git pull
git merge staging
git push origin main
```
