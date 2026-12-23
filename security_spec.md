# Firestore Security Specification (Phase 0: Payload-First Security TDD)

## 1. Data Invariants
1. **Strict Ownership**: Every document in `/projects/{projectId}`, `/presets/{presetId}`, and `/users/{userId}` belongs strictly to the authenticated, email-verified user (`request.auth.uid == ownerId` / `userId`).
2. **PII Isolation**: No email addresses, phone numbers, or street addresses are stored in `/users/{userId}` or queried across users; `/users/{userId}` permits single-document `get` and writes ONLY by its verified owner (`allow list: if false`).
3. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` can never be changed after creation (`incoming().ownerId == existing().ownerId`, `incoming().createdAt == existing().createdAt`). `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
4. **Terminal State Lock**: A `WinterGardenProject` with `status == 'approved'` cannot be modified via subsequent client updates.
5. **Path Hardening & Volumetric Bounds**: All document IDs match `^[a-zA-Z0-9_-]+$` (`<= 128` chars). Every string length and numeric CAD parameter is bounded identically to `firebase-blueprint.json` and `schemaConstraints.ts`.
6. **Zero Shadow Fields**: `create` enforces `hasAll` and `hasOnly`; `update` enforces `affectedKeys().hasOnly(...)` + full `isValid*()` validation.
7. **No Unscoped Lists**: `allow list` on `/projects` and `/presets` explicitly checks `resource.data.ownerId == request.auth.uid`.

## 2. The "Dirty Dozen" Payloads (Expected: `PERMISSION_DENIED`)
1. **Unauthenticated Read/Write**: `request.auth == null` reading `/projects/{id}` or writing `/presets/{id}`.
2. **Unverified Email Spoof**: Authenticated user with `request.auth.token.email_verified == false` attempting to create `/projects/p1`.
3. **Identity Spoofing on Create**: User A (`uid: "userA"`) sending `ownerId: "userB"` when creating `/projects/p1`.
4. **Ownership Hijack on Update**: User A updating `ownerId` on their own project to `"userB"`.
5. **Shadow Ghost Field Injection**: Creating a project with an extra undeclared field `isVerified: true` or `adminOverride: true`.
6. **ID Poisoning / Oversized Document ID**: Writing `/projects/${'x'.repeat(200)}` or `/projects/bad$id`.
7. **Denial-of-Wallet Oversized String**: Sending `projectName` with 5,000 characters (`> 120`).
8. **Out-of-Bounds Parametric Value**: Sending `widthMm: 999999` (`> 12000`) or `rafterCount: 500` (`> 18`).
9. **Client-Spoofed Timestamp**: Sending `createdAt` in the past instead of `request.time`.
10. **Terminal State Bypass**: Modifying `widthMm` or `unitMarginPercent` when `existing().status == 'approved'`.
11. **Unscoped List Query Scraping**: Listing `/projects` without `where('ownerId', '==', uid)` or querying another user's `ownerId`.
12. **PII / Profile Enumeration**: Attempting `list` on `/users` or `get` on `/users/otherUserUid`.
