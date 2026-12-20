# Security Specification — Mindwile Outreach

## 1. Data Invariants
1. Every document in `contacts`, `templates`, and `messages` belongs strictly to a single verified Firebase Auth user (`ownerId == request.auth.uid` and `request.auth.token.email_verified == true`).
2. `users/{userId}` documents cannot be listed and can only be read/written by the matching verified user (`userId == request.auth.uid`).
3. Every `OutreachMessage` must reference an existing `contacts/{contactId}` document owned by `request.auth.uid`.
4. Once an `OutreachMessage` reaches terminal state `status == 'sent'`, it cannot be modified or deleted by the client.
5. `createdAt` and `updatedAt` timestamps must match `request.time` on creation; `createdAt` and `ownerId` are immutable on update.
6. All string lengths, enum values, and document IDs are strictly bounded and validated.
7. Secrets (`GEMINI_API_KEY`, `SMTP_PASS`, `LINKUP_API_KEY`, `LINKUP_LOGIN_TOKEN`) live strictly on the server in `process.env` or in-memory server session storage—never in Firestore or browser code.

## 2. Adversarial "Dirty Dozen" Payloads
1. **Unverified email create** on `/contacts/c1`: `email_verified: false` -> DENIED.
2. **Cross-user ownerId spoof** on `/contacts/c2`: User A sets `ownerId: "userB"` -> DENIED.
3. **Shadow field injection** on `/contacts/c3`: adds `isAdmin: true` -> DENIED (`hasOnly`).
4. **Oversized ID poisoning** on `/contacts/<150-char-id>` -> DENIED (`isValidId`).
5. **Invalid channel enum** on `/templates/t1`: `channel: "sms"` -> DENIED.
6. **Client-forged createdAt timestamp** on `/templates/t2`: `createdAt: 2020-01-01` -> DENIED.
7. **Unscoped list query** on `/contacts` without `where('ownerId', '==', uid)` -> DENIED.
8. **Orphaned message create** on `/messages/m1`: `contactId: "nonexistent"` -> DENIED.
9. **Cross-user message creation** on `/messages/m2`: `contactId` belongs to User B -> DENIED.
10. **Sent message tampering** on `/messages/sent1`: update `body` when `existing().status == 'sent'` -> DENIED.
11. **Value poisoning** on `/messages/draft1`: `body: 12345` or `body.size() > 8000` -> DENIED.
12. **PII cross-user read** on `/users/userB` or `/contacts/userB_contact` -> DENIED.
