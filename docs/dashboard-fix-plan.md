# Dashboard fix plan

Handoff from a code review of commit `f4b7126` (main). Line numbers are from that commit, so search for the quoted code if they have moved.

## How to work

- Create the branch `fix/dashboard-review` from `main`. One commit per batch. Do not push, merge or deploy unless Ansif asks.
- Do not run migrations or seeds against the live database. Generate the migration and leave running it to Ansif.
- Confirm each bug in the code before fixing it. Add a backend test for each backend fix.
- After each batch run `npx tsc --noEmit` and `npm test` in `backend/`, and the type check and build in `dashboard/`. Then stop and report before the next batch.
- Out of scope: everything in `website/`, and WhatsApp template broadcasts (they need templates approved by Meta).

**Test baseline before any change:** 564 passed, 10 failed. Two failures are bug 1.2 below. The other eight are outdated assertions in `auth`, `auth_mfa`, `auth_security` and `settings_audit`. `middleware`, `expenses` and `orders` tests also need a `backend/.env` to load. `tsc` reports 3 errors in `tests/auth_mfa.test.ts`.

## Batch 1: Replies and AI

**1.1 A message that arrives while the AI is writing is never answered.**
`backend/src/queue/jobs/processMessage.ts`, `selectBatch`. The AI reply row is stored after the customer's second message, and any outbound row counts as a boundary, so the second message is skipped. `backend/src/services/fallback.ts` also treats it as answered.
- Store `inReplyTo: <latest inbound id>` in the auto-reply's metadata.
- In `selectBatch`, the boundary for such a reply is the message it answered, not the reply itself. Rows without `inReplyTo` keep today's behaviour.
- In `fallback.ts`, a reply to an earlier message must not count as answering a later one.
- Test: m1 processed, m2 arrives, reply to m1 stored. The next batch must be `[m2]`.

**1.2 The AI replies even when it knows facts are missing.**
`backend/src/ai/rules.ts`, `canAskForMore`. Commit `18c6c4b` was meant for custom orders but covers every auto-reply intent.
- `missing_facts` must escalate for every intent except `custom_order` and `greeting`.
- The failing tests in `ai_rules.test.ts` and `ai_prompt_human.test.ts` must pass unchanged. Add a test that `custom_order` still asks a question.

**1.3 Messages are lost when saving fails.**
`backend/src/routes/webhooks.ts`. Errors are caught per message and the route always returns 200, so Meta never resends.
- If storing a customer message, owner echo or Instagram comment fails for a temporary reason, finish the other items and then return 5xx.
- Permanent bad-data errors are logged and still return 200, so one bad message cannot retry forever. Check both `err.code` and `err.cause.code`, because drizzle wraps errors.
- When a resend hits the duplicate path, queue AI processing again if the conversation is `ai_active`. STOP/START messages must never reach the AI this way or be acknowledged twice.

**1.4 A photo that fails to download alerts nobody.**
`webhooks.ts` and `backend/src/services/meta/inboundMedia.ts`. The customer is told the team will reply, but no escalation is created.
- Store a visible marker such as "[Photo could not be downloaded]" after any caption, and set `metadata.mediaFailed`.
- Escalate without calling the AI, using an existing escalation reason. Respect pause.

## Batch 2: GST and normal bills

**What is wrong now**
- `dashboard/src/components/orders/InvoiceButton.tsx` lets you pick Normal or GST when making the PDF, but `InvoiceDocument.tsx` only changes the title and shows or hides one GST line. Nothing is recalculated.
- GST bill for a normal order: prints "GST (Included)" and "As applicable".
- Normal bill for a GST order: hides the GST line, but the total still includes the GST.
- `createTotal` and `editTotal` in `dashboard/src/pages/Orders.tsx` leave GST out, while `backend/src/routes/orders.ts` adds it.
- The edit form cannot change the bill type or GST %.
- `PaymentsPanel.tsx` renders `<InvoiceButton order={fullOrder} />` without `upiId`, so every PDF prints the placeholder `sabaart@upi`.

**What Ansif has confirmed**
- The shop is GST registered.
- GST % is a custom field typed per order. No fixed rates per product.

**What to build**
- The bill type is saved on the order and the PDF always follows it. Remove the choice from the PDF dialog.
- Add bill type, GST % and customer GSTIN to the edit form as well as the create form. Lock them once a payment is recorded as paid.
- The GST % field accepts any typed value, including decimals. `gst_rate` is an integer today and the API caps it at 28, so change the column to numeric and set the API limit to 0-100. A GST bill needs a rate above 0. Do not silently fall back to 18.
- Show taxable value, GST amount and Grand Total live in both forms, matching the backend's rounding.
- Normal bill: plain "INVOICE" with no tax wording and no GSTIN.
- GST bill: "TAX INVOICE" with shop GSTIN, customer GSTIN if given, HSN per item, taxable value, GST % and amount, place of supply. Split into CGST + SGST for Tamil Nadu, IGST for other states.
- GST bills get their own continuous number series, assigned once and safe when two are created together.
- Add shop GSTIN and address to Settings (`businesses.settings` can hold them). Block GST bills with a clear message until the GSTIN is saved.
- Use the real UPI ID from the knowledge base. If it is missing or the read fails, show an error. Also remove the `sabaart@upi` fallback in `backend/src/routes/payments.ts`.
- Do not change the amounts of existing orders.

**Ask Ansif before building this batch**
1. Do prices already include GST, or is it added on top? The app adds it on top today.
2. Which HSN codes apply? Leave the field editable.
3. His CA should confirm the bill format and number series.

## Batch 3: Money and wrong-customer mistakes

- **3.1 Payment links can go to the wrong person.** `backend/src/routes/orders.ts`, `findOrCreateCustomerConversation` falls back to matching by name. Remove that, and compare phone numbers in one normalised format (`+91`, spaces and a missing country code must all match).
- **3.2 The wrong payment message can be sent.** `PaymentRequestModal.tsx` keeps the previous payment's text until the new link loads. Key the modal by `payment.id` and disable Send until its own link has loaded.
- **3.3 Paid records can be changed from the public link.** `backend/src/routes/payments.ts`, `submit-utr` blocks only `void`. Allow it only while `pending`, limit the length, rate-limit it, and return only `ok` and `message`. Remove `note` from the public GET because it is an internal note.
- **3.4 A failed load looks like "Unpaid".** `PaymentsPanel.tsx` and the orders list in `Orders.tsx` ignore errors. Show an error with Retry.

## Batch 4: Logins and access

- **4.1 Default passwords.** `backend/src/db/seed.ts` creates `changeme123` and `staffpass123`. Read them from env and fail if unset. `Login.tsx` shows these logins when `VITE_ENABLE_DEMO_LOGINS=true`, which `dashboard/.env.example` turns on. Default it to false.
- **4.2 The seed overwrites the knowledge base,** including the UPI ID. Use `onConflictDoNothing`.
- **4.3 Staff can read other chats.** In `backend/src/routes/conversations.ts`, `/summarize` and `PATCH /:id/tag` do not check access. Use the same access check as the other staff routes.
- **4.4 Old sessions stay valid.** Add a `token_version` column to users, put it in the JWT, check it in `lib/userStatus.ts`, and increase it on password change and logout. Tell Ansif that logout will then sign out all of that user's devices.

## Batch 5: Everyday use

- **5.1** `Inbox.tsx` and `StaffChat.tsx` replace the chat when a background refresh fails, which wipes the typed reply. Show the full error only when there is no loaded data.
- **5.2** `IGComments.tsx` keeps `manualPublicText` and `manualDmText` when you switch comments, so a draft can go to the wrong customer. Clear them when `selectedCommentId` changes.
- **5.3** `ReplyBox.tsx`: on touch devices Return adds a new line. On desktop Enter still sends.
- **5.4** Update the eight outdated tests to match optional 2FA and the digest settings.

## For Ansif to do by hand

- If the live app was ever seeded, change the `changeme123` and `staffpass123` passwords now.
- Check that `VITE_ENABLE_DEMO_LOGINS` is not `true` on the live dashboard.
- Tell customers the right UPI ID if any PDF with `sabaart@upi` was sent to them.
- Do not send live WhatsApp broadcasts until templates are connected.
