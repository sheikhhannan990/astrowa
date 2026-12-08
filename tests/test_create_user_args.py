import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import create_user  # noqa: E402


def test_existing_member_only_username():
    assert create_user.parse_args(["Hannan"]) == ("hannan", None, None)


def test_new_member():
    assert create_user.parse_args(["ayyan", "Ayyan", "agent"]) == ("ayyan", "Ayyan", "agent")


@pytest.mark.parametrize("argv", [[], ["a"], ["has space"], ["x@y.com"], ["ayyan", "Ayyan", "owner"],
                                  ["ayyan", "", "agent"], ["ayyan", "Ayyan"]])
def test_rejects_bad_input(argv):
    with pytest.raises(ValueError):
        create_user.parse_args(argv)


def test_login_email_matches_frontend():
    app_jsx = open(os.path.join(os.path.dirname(__file__), "..", "frontend", "src", "App.jsx")).read()
    assert f"const LOGIN_DOMAIN = '{create_user.LOGIN_DOMAIN}'" in app_jsx
    assert create_user.login_email("ayyan") == "ayyan@team.astrolamps.pk"
