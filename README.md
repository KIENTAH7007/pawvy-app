# Pawvy App - Part 3c (Excel title fix and editable expense categories)

Apply after Part 3b. 5 complete files (not diffs). Nothing was pushed by me.

## What changed
1. Claim Excel (Lines): title and subtitle rows are taller and the column widths are wider, so "Rate (RM per SGD)" and the other headings show in full. The sheet also prints landscape on one page wide.
2. Expense categories are now yours to edit: Expense Claims page, button "Edit categories". One category per line; add a line to add a category, delete a line to remove one. The order is the order on the phone page. The Add expense form (desktop and phone) uses the same list. Expenses already saved keep their old category even if you remove it from the list. No database change (stored in the existing app_meta table).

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
git commit -m "Part 3c: claim Excel layout fix, editable expense categories"
git push origin staging
```

## Step 2 - after checking staging, MAIN
```
git checkout main
git pull
git merge staging
git push origin main
```
