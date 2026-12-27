# Strokes Art Studio on ChatGPT Sites

This port uses the studio's existing HTML, CSS and browser JavaScript. A Cloudflare Worker serves the app and runs the API. D1 holds client, schedule, attendance and finance records. The private R2 bucket retains the normalized source snapshot from a successful Google Sheets import.

Run `npm run build` to assemble the Worker and schema migrations under `dist/`. There are no npm dependencies. The `.openai/hosting.json` file declares the ChatGPT Site and storage bindings.

Set `STUDIO_OWNER_EMAIL` in the Sites environment to the Site owner's ChatGPT email. The owner's first authenticated request grants studio administrator access. Staff need both a grant in ChatGPT Sites and an active studio account for their ChatGPT email. Users and roles are managed in the studio's **Users** panel. Legacy passwords are excluded from the import.

For a fresh migration, download the Google spreadsheet as Excel and convert it with `python scripts/convert-workbook.py studio.xlsx studio.json`. Keep both files outside the source checkout. The owner can upload the JSON from **Users → Import Google Sheets data** on an empty studio. If D1 saves the records and the R2 write fails, retry with the same file to finish the backup.

## Students and programmes

Use **Add student** to save a profile or start the first enrolment. Use **+ Enrol** on an existing student for another programme. Each plan has its own attendance, session dates and payment ledger. A student can have one active plan per programme. Extend a current plan or start another after completion or deactivation.

**Programmes** shows active rosters. Administrators can add or rename a programme, adjust its suggested ages and close it to new enrolments. Ages are advisory. Existing plans remain accessible after a programme closes. For a day with several programmes, select the programme before taking attendance.

Migration 0001 adds student and programme tables and nullable plan references. The first authorised dashboard request initialises the catalogue and links each unlinked legacy plan to its own profile in a transaction. Names alone never cause a merge. Use the **Unassigned** filter and **Assign programme** to label existing plans without creating new dates or payments. The original client ID remains the plan ID. Historical payment and attendance entries preserve their recorded names.

## Local checks

Use Node 24 or later. Run `npm test` for the Worker regression tests or `npm run dev` for a disposable local preview. Both use isolated in-memory SQLite databases. The preview supplies a fictional administrator and discards records when stopped. Use fictional data only. Only the built Worker runs on Sites.
