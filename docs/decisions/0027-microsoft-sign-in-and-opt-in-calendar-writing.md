# ADR 0027: Microsoft sign-in for existing accounts and opt-in calendar writing

Date: 2026-12-18. Status: Accepted. Extends ADR 0022 and ADR 0023, which made
Microsoft calendars read-only.

## Sign-in

Microsoft sign-in opens an account that already exists in Samvev. It never
creates one and never matches on email. An identity is SHA-256 of the tenant id
and object id from an ID token whose signature, issuer, audience, expiry and
nonce are validated. One account has at most one identity, and the reverse.

Linking requires a signed-in session and the current password. The attempt is
bound to that session and to an HttpOnly, SameSite=Strict browser cookie. The
cross-site callback only stores an encrypted code; completion happens from our
own origin. Microsoft tokens validate the identity once and are not stored.

Accounts keep their password. An invitation still sets one, and can then
continue directly to linking. This avoids lockout when Microsoft is unavailable.

## Calendar writing

Sign-in, calendar reading and calendar writing are separate consents under one
app registration. Writing needs `Calendars.ReadWrite`, requested only when the
connection owner asks for it. A cancelled or abandoned request restores the
read connection. Consent alone turns nothing on: the owner enables each calendar.

One server-side rule decides writing, checked again directly before the provider
call. The connection owner may write. Another adult needs the owner's permission
for that calendar, `household.manage` and read access to the calendar. Children
and displays can never write. Household managers cannot override the owner.

Samvev changes single events and single occurrences without participants. Others
must be changed in Outlook, because Microsoft notifies participants. A change
compares the event version the user saw with a fresh read, and sends `If-Match`.
The snapshot is synced after a write. The audit log has no event content.

Calendar connections use the same tenant and object id, never `sub`, because
`sub` is different for each app. Each connection stores the client ID it was
approved with, so replacing the Entra app marks older connections for a new
connection. Sign-in links survive the change.

## Consequences

Events can be changed outside Samvev between the fresh read and the write. If
Microsoft does not honour `If-Match` for events, that short window remains. See
the [validation list](../backlog/M3_INTEGRATION_VALIDATION.md).
