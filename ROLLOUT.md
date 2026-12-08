# Rollout: logins, handler workflow, Shopify sync

Do these steps **in order**. Every step keeps the live inbox working; nothing
customer-facing changes until you switch it on.

Already done (by Claude, Dec 8): the database step 1 (`sql/2026_12_handler_workflow.sql`)
was applied to Supabase. It only *added* columns/tables, so the current inbox is unaffected.

---

## 1. Supabase settings (2 min)
1. Supabase → **Authentication → Sign In / Providers → Email**: make sure Email is enabled.
2. Same page: **turn OFF "Allow new users to sign up"**. Only you create logins.

## 2. Shopify app (10 min)
Since January 2026 Shopify no longer lets you make a custom app inside the store
admin; apps are made in the **Dev Dashboard** and give a Client ID + Client secret.
1. Sign in to https://dev.shopify.com/dashboard with the **store owner's** Shopify login
   (the app must belong to the same Shopify account as the store).
2. **Create app** → name it "AstroLamps Inbox" → start from the Dev Dashboard (no CLI).
3. In the app's version settings, **Access scopes**: `read_orders`, `write_orders`.
   App URL can be `https://astrolamps.pythonanywhere.com/`. **Release** the version.
4. **Install** the app on the store (Home / Overview → Install app → pick AstroLamps → Install).
5. App → **Settings**: copy the **Client ID** and **Client secret**.
6. Shopify admin → **Settings → Notifications → Webhooks**: copy the key in
   "Your webhooks will be signed with …" (this is SHOPIFY_WEBHOOK_SECRET).
7. Shopify → Orders: filter **Tagged with = READY** and **Fulfillment status = Unfulfilled** →
   **Save as** "Ready to book".

## 3. Backend (PythonAnywhere)
1. Bash console:
   ```bash
   cd ~/astrowa            # your project folder
   git fetch origin
   git checkout claude/handler-workflow-security   # or main after merging the PR
   git pull
   ```
2. Add to the `.env` file (see `.env.example`):
   ```
   SUPABASE_ANON_KEY=...            # Supabase → Project Settings → API → anon public key
   AUTH_REQUIRED=false
   SHOPIFY_STORE_DOMAIN=a6c7f6-f8.myshopify.com
   SHOPIFY_CLIENT_ID=...            # from step 2.5
   SHOPIFY_CLIENT_SECRET=...        # from step 2.5
   SHOPIFY_WEBHOOK_SECRET=...       # from step 2.6
   META_APP_SECRET=...              # Meta app dashboard → App settings → Basic
   WEBHOOK_VERIFY_MODE=log
   ```
3. **Web tab → Reload**. Open `https://<your-backend>/` — it should say `"status": "running"`.
   The old inbox keeps working exactly as before.

## 4. Create the logins
People sign in with a **username** (no email). Hannan (admin) and Ayyan (order
handler) are already set up in the team list; just set their passwords. In a Bash
console (it asks for the password twice; min 10 characters):
```bash
cd ~/astrowa
python3 scripts/create_user.py hannan
python3 scripts/create_user.py ayyan
```
To add someone new later: `python3 scripts/create_user.py <username> "Name" admin|agent`.
Run it again with the same username to reset a forgotten password.

## 5. Frontend (Netlify)
Merge the pull request (or deploy the branch). Netlify builds it automatically.
Open the inbox → you'll see a **sign-in screen**. Sign in as admin and check:
- Admin page loads, "Verify payments" and "Team activity" show.
- **Tools → Import last 30 days** → adds the orders the inbox never received (fixes the
  "30 days shows fewer orders" problem).
- Open an order → Edit address → it changes in Shopify too.
- Mark a confirmed order READY → it appears in Shopify's "Ready to book" view.

## 6. Switch logins on for everyone
`.env`: `AUTH_REQUIRED=true` → **Reload**. From now on nothing works without signing in.

## 7. Lock the database
Run `sql/2026_12_lockdown_after_login.sql` in Supabase → SQL Editor (or ask Claude to).
This removes public access to chats/orders and makes WhatsApp media private.
Then check the inbox still loads chats, pictures and orders while signed in.

## 8. Turn on webhook signature checks
After a day on `WEBHOOK_VERIFY_MODE=log`, check the PythonAnywhere **error log** for
`[webhook-auth] shopify: signature OK` and `[webhook-auth] meta: signature OK`.
If you only see OK lines: set `WEBHOOK_VERIFY_MODE=enforce` → Reload.
If you see `INVALID`, the secret is wrong — fix it before enforcing (enforcing with a wrong
secret would block new orders).

## 9. Shopify Order Handler role
Remove the **Cancel** permission (and keep Mark as paid / Edit orders / Refund off).

---

### What changed for the order handler
- Signs in with his own username; can't open the Admin page or do admin actions (checked on the server).
- **My work** page: his lists in the order of his day, each one regardless of order date.
- READY is set by him (button), pushed to Shopify as the `READY` tag; removed automatically on
  cancel / didn't-pick-up / shipped.
- Address edits are saved to Shopify too — no more editing Shopify by hand.
- Bank: upload/paste screenshot → "Screenshot received"; only admins mark PAID (with a
  confirmation box), which marks Shopify paid + READY.
- No automatic address warnings; cancelled orders are never cancelled in Shopify.

### Tests
```bash
pip install -r requirements-dev.txt
python3 -m pytest -q
```
