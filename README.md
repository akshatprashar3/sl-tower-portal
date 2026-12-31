# SL TOWER Portal (v6)

## What's New in v6
- **Auto-Split Fixed Charges**: Saving a **Main Bill** automatically creates a ledger entry in `Sub_Meters_Billing` for every active tenant overlapping that billing period, pushing their equal `Fixed_Share`.
- **Dual Mode**: Leave `Fixed Charges to Split` as `0` to auto-derive the residual (`Net Billable - Total Tenant Units * Unit Rate`) once tenant units are entered, or type a fixed charge amount directly to push it immediately.
- **Auto-Sync on Edit**: Adding or editing units on any tenant bill under a linked `Bill_ID` automatically calls `syncFixedSharesForBill_()` to update every active tenant's equal share and total.

## Files Included
- `Code.gs` — Google Apps Script backend
- `index.html` / `owner.html` — Admin dashboard
- `tenant.html` — Private tenant dashboard (`?k=ACCESS_KEY`)
- `assets/app.js` — API endpoint wrapper (set `SCRIPT_URL`)
- `assets/floor.js` — Tenant table loader
