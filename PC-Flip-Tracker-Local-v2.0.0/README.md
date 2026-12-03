# PC Flip Tracker 2.0.0 Local Edition

Original mobile app v1.0.8 converted to local IndexedDB storage. No backend, login, third-party scripts or remote database. Install from a static HTTPS host (such as GitHub Pages); open in Safari and Add to Home Screen. Start the installed app while online to cache its files before going offline.

## Deploy
Create a new GitHub repository named PC-Flip-Tracker-Local, upload the extracted files at the repository root, then Settings > Pages > Deploy from a branch > main > / (root). Public GitHub Pages hosts the application code, not your records. Never commit exported backups to a repository. Use the installed app consistently on the same URL; storage is per origin and browser/app context. A URL change or deletion of the app can make stored records inaccessible. Export a JSON backup regularly and store it separately. Restore replaces current records after confirmation. Backups contain your personal financial records and are not encrypted by the app.

## Data and accounting
Inventory prices are per unit. Assignments and returns are atomic IndexedDB transactions. Header realized profit is sale prices greater than zero minus assigned part costs for those builds. Zero sale price is treated as unsold. Editing/deleting sold builds or their assigned parts changes historic totals; this version is not an immutable accounting ledger. Pending purchases, cash balance, CSV export and syncing are future features. No old Supabase data is included in the uploaded source archive. JSON restore accepts this local edition's schema only.

## Verification
JavaScript syntax checks completed. Browser smoke test could not start because the execution environment blocked localhost navigation; offline caching, iPhone persistence and backup round-trip must be verified on a real device before relying on this app for sole recordkeeping.
