"""Create a login, or reset its password, for a team member.

Run from the project folder on PythonAnywhere (a Bash console):

    python3 scripts/create_user.py hannan            # team member already set up
    python3 scripts/create_user.py ayyan "Ayyan" agent   # new team member

It asks for the password (typed twice, never shown). The person then signs in
to the inbox with just the username and that password.

Roles: admin (founders) or agent (order handler).
Run it again with the same username to reset the password (or change the role).
"""
import getpass
import os
import re
import sys

from dotenv import load_dotenv
from supabase import create_client

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env"))
load_dotenv()

# Supabase logins need an email; usernames map to this internal address, which
# never receives mail. Must match LOGIN_DOMAIN in frontend/src/App.jsx.
LOGIN_DOMAIN = "team.astrolamps.pk"
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,29}$")
ROLES = ("admin", "agent")


def login_email(username):
    return f"{username}@{LOGIN_DOMAIN}"


def parse_args(argv):
    """(username, name or None, role or None) — or raises ValueError."""
    if len(argv) not in (1, 3):
        raise ValueError("usage")
    username = argv[0].strip().lower()
    if not USERNAME_RE.match(username):
        raise ValueError("Username: 2–30 characters, letters/numbers (and . _ -), no spaces.")
    if len(argv) == 1:
        return username, None, None
    name, role = argv[1].strip(), argv[2].strip().lower()
    if not name:
        raise ValueError("Give the person's name.")
    if role not in ROLES:
        raise ValueError("Role must be admin or agent.")
    return username, name, role


def find_login(sb, email):
    page = 1
    while True:
        users = sb.auth.admin.list_users(page=page, per_page=200)
        if not users:
            return None
        for u in users:
            if (u.email or "").lower() == email:
                return u.id
        if len(users) < 200:
            return None
        page += 1


def main():
    try:
        username, name, role = parse_args(sys.argv[1:])
    except ValueError as e:
        print(__doc__ if str(e) == "usage" else str(e))
        sys.exit(1)

    sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    rows = sb.table("staff").select("*").eq("username", username).execute().data or []
    member = rows[0] if rows else None
    if not member and not name:
        print(f"No team member with username '{username}'. Add them with:\n"
              f'  python3 scripts/create_user.py {username} "Their Name" agent')
        sys.exit(1)

    password = getpass.getpass(f"New password for {username} (min 10 characters): ")
    if len(password) < 10:
        print("Password too short — use at least 10 characters.")
        sys.exit(1)
    if password != getpass.getpass("Type it again: "):
        print("Passwords don't match.")
        sys.exit(1)

    email = login_email(username)
    auth_id = find_login(sb, email)
    if auth_id:
        sb.auth.admin.update_user_by_id(auth_id, {"password": password, "email_confirm": True})
        print(f"Password updated for {username}.")
    else:
        auth_id = sb.auth.admin.create_user({"email": email, "password": password, "email_confirm": True}).user.id
        print(f"Login created for {username}.")

    fields = {"username": username, "email": email, "auth_user_id": auth_id, "active": True}
    if name:
        fields["name"] = name
    if role:
        fields["role"] = role
    if member:
        sb.table("staff").update(fields).eq("user_id", member["user_id"]).execute()
    else:
        sb.table("staff").insert(fields).execute()
    final = sb.table("staff").select("name,role").eq("username", username).execute().data[0]
    print(f"Done: {final['name']} ({final['role']}) signs in with username '{username}'.")


if __name__ == "__main__":
    main()
