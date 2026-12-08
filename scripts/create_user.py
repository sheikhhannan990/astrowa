"""Create (or reset) a login for a team member.

Run from the project folder on PythonAnywhere (a Bash console):

    python3 scripts/create_user.py arham@example.com "Arham" admin
    python3 scripts/create_user.py astrolampsorders@gmail.com "Order Handler" agent

It asks for the password (typed twice, never shown), creates the Supabase
Auth login with the email already confirmed, and links it to the team
member with that email (creating the team member if needed).

Roles: admin (founders) or agent (order handler).
Run it again with the same email to reset that person's password or role.
"""
import getpass
import os
import sys

from dotenv import load_dotenv
from supabase import create_client

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env"))
load_dotenv()


def main():
    if len(sys.argv) != 4 or sys.argv[3] not in ("admin", "agent"):
        print(__doc__)
        sys.exit(1)
    email, name, role = sys.argv[1].strip().lower(), sys.argv[2].strip(), sys.argv[3]
    if "@" not in email or not name:
        print("Give a real email and a name.")
        sys.exit(1)
    password = getpass.getpass("New password (min 10 characters): ")
    if len(password) < 10:
        print("Password too short — use at least 10 characters.")
        sys.exit(1)
    if password != getpass.getpass("Type it again: "):
        print("Passwords don't match.")
        sys.exit(1)

    sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])

    # Find an existing login with this email.
    auth_id = None
    page = 1
    while auth_id is None:
        users = sb.auth.admin.list_users(page=page, per_page=200)
        if not users:
            break
        for u in users:
            if (u.email or "").lower() == email:
                auth_id = u.id
                break
        if len(users) < 200:
            break
        page += 1

    if auth_id:
        sb.auth.admin.update_user_by_id(auth_id, {"password": password, "email_confirm": True})
        print(f"Login for {email} already existed — password updated.")
    else:
        created = sb.auth.admin.create_user({"email": email, "password": password, "email_confirm": True})
        auth_id = created.user.id
        print(f"Login created for {email}.")

    rows = sb.table("staff").select("*").ilike("email", email).execute().data or []
    rows = [r for r in rows if (r.get("email") or "").lower() == email]
    if not rows:
        rows = sb.table("staff").select("*").eq("auth_user_id", auth_id).execute().data or []
    if not rows:
        # An existing team member from the old name picker (same name, no
        # email yet) keeps their history instead of getting a duplicate.
        rows = [r for r in (sb.table("staff").select("*").ilike("name", name).execute().data or [])
                if not r.get("email") and not r.get("auth_user_id")]
    fields = {"email": email, "name": name, "role": role, "auth_user_id": auth_id, "active": True}
    if rows:
        sb.table("staff").update(fields).eq("user_id", rows[0]["user_id"]).execute()
        print(f"Team member updated: {name} ({role}).")
    else:
        sb.table("staff").insert(fields).execute()
        print(f"Team member added: {name} ({role}).")
    print("Done. They can now sign in to the inbox with this email and password.")


if __name__ == "__main__":
    main()
