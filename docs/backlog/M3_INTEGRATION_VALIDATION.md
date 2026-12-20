# M3-HA-001 — validate the future Home Assistant handoff

Status: open; local documentation issue only. No GitHub issue or workflow created.

Before claiming a supported Home Assistant/OpenAI integration:

- Obtain explicit authorization and non-production credentials for the chosen HA release/provider.
- Validate REST-command header secrets, JSON templating and response handling.
- Confirm the chosen provider exposes an `ai_task` entity and structured generation; a placeholder is not an installed integration.
- Map approved data to stable Samvev person/display IDs outside model control.
- Persist external IDs, exact submitted payloads and returned revisions across restarts. Retry identical payloads; reconcile 409 rather than blindly overwrite.
- Exercise timeouts, 401/403, 409, 429 and unavailable Samvev with bounded retries.
- Exercise create/update/withdraw, rotation/revocation and display consent with synthetic data.
- Verify secrets do not leak through HA traces/logs. Preserve source timestamps, language and uncertainty; never invent missing information.

The locally tested boundary is HTTP → PostgreSQL → authorized SSE projection →
browser. Real Calendar, Spond, school, weather and Nest fetching and actual AI Task
execution are intentionally unvalidated and inactive.

# M3-MS-001 — validate Microsoft sign-in and calendar writing with real accounts

Status: open. All automated evidence uses synthetic identities and events. The owner
tests with a real app registration; never paste secrets or calendar content here.

- Sign in with a personal and an organization account through tenant `common`.
- Confirm whether the organization requires admin approval for `Calendars.Read` and `Calendars.ReadWrite`.
- With an account from another organization, confirm whether the approval message appears on Microsoft's page or returns to Samvev.
- Confirm that calendar consent returns an ID token with `tid` and `oid` for work and personal accounts, in the browser and with a device code.
- After an app change, confirm that sign-in still finds the same account.
- Confirm that Graph rejects a stale `If-Match` on event update and delete. Microsoft documents `@odata.etag` and `transactionId` for events, but not this header on these two calls. Samvev also compares versions before writing.
- Confirm that an all-day event created with UTC midnight stays on the same date in Outlook.
- Change one occurrence of a series and confirm that the rest is unchanged.
- Cancel the write consent and confirm that reading continues.
- Complete sign-in from the installed iPhone app, where Microsoft may open outside the app.
