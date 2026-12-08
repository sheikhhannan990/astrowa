"""Dev Dashboard apps: Client ID/secret swapped for a 24h token, renewed automatically."""
import pytest

import shopify_admin


class Resp:
    def __init__(self, status, body):
        self.status_code, self._body = status, body

    def json(self):
        return self._body


@pytest.fixture(autouse=True)
def env(monkeypatch):
    monkeypatch.setenv("SHOPIFY_STORE_DOMAIN", "astro.myshopify.com")
    monkeypatch.delenv("SHOPIFY_ADMIN_TOKEN", raising=False)
    monkeypatch.setenv("SHOPIFY_CLIENT_ID", "cid")
    monkeypatch.setenv("SHOPIFY_CLIENT_SECRET", "csecret")
    shopify_admin._forget_token()
    yield
    shopify_admin._forget_token()


def fake_shopify(monkeypatch, token_responses, api_statuses=None):
    calls = {"token": 0, "api": [], "token_body": None}
    api_statuses = list(api_statuses or [])

    def post(url, data=None, json=None, headers=None, timeout=None):
        if url.endswith("/admin/oauth/access_token"):
            calls["token"] += 1
            calls["token_body"] = data
            return token_responses.pop(0)
        calls["api"].append(headers["X-Shopify-Access-Token"])
        status = api_statuses.pop(0) if api_statuses else 200
        return Resp(status, {"data": {"shop": {"name": "AstroLamps"}}} if status == 200 else {})
    monkeypatch.setattr(shopify_admin.requests, "post", post)
    return calls


def test_configured_with_client_credentials(monkeypatch):
    assert shopify_admin.configured()
    monkeypatch.setenv("SHOPIFY_CLIENT_SECRET", "")
    assert not shopify_admin.configured()


def test_token_fetched_once_and_reused(monkeypatch):
    calls = fake_shopify(monkeypatch, [Resp(200, {"access_token": "tok1", "expires_in": 86399, "scope": "read_orders,write_orders"})])
    assert shopify_admin.graphql("{ shop { name } }") == {"shop": {"name": "AstroLamps"}}
    shopify_admin.graphql("{ shop { name } }")
    assert calls["token"] == 1 and calls["api"] == ["tok1", "tok1"]
    assert calls["token_body"] == {"grant_type": "client_credentials", "client_id": "cid", "client_secret": "csecret"}


def test_token_renewed_after_expiry(monkeypatch):
    calls = fake_shopify(monkeypatch, [Resp(200, {"access_token": "tok1", "expires_in": 86399}),
                                       Resp(200, {"access_token": "tok2", "expires_in": 86399})])
    shopify_admin.graphql("{ shop { name } }")
    shopify_admin._TOKEN_CACHE["expires"] = 0  # a day later
    shopify_admin.graphql("{ shop { name } }")
    assert calls["api"] == ["tok1", "tok2"]


def test_401_gets_new_token_and_retries_once(monkeypatch):
    calls = fake_shopify(monkeypatch, [Resp(200, {"access_token": "old", "expires_in": 86399}),
                                       Resp(200, {"access_token": "new", "expires_in": 86399})],
                         api_statuses=[401, 200])
    assert shopify_admin.graphql("{ shop { name } }")["shop"]["name"] == "AstroLamps"
    assert calls["api"] == ["old", "new"]


def test_persistent_401_stops_after_one_retry(monkeypatch):
    fake_shopify(monkeypatch, [Resp(200, {"access_token": "a"}), Resp(200, {"access_token": "b"})],
                 api_statuses=[401, 401])
    with pytest.raises(shopify_admin.ShopifyError):
        shopify_admin.graphql("{ shop { name } }")


def test_bad_credentials_give_clear_error(monkeypatch):
    fake_shopify(monkeypatch, [Resp(400, {"error": "invalid_client"})])
    with pytest.raises(shopify_admin.ShopifyError, match="Client ID"):
        shopify_admin.graphql("{ shop { name } }")


def test_other_organization_error(monkeypatch):
    fake_shopify(monkeypatch, [Resp(400, {"error": "shop_not_permitted"})])
    with pytest.raises(shopify_admin.ShopifyError, match="same Shopify account"):
        shopify_admin.graphql("{ shop { name } }")


def test_static_token_still_works(monkeypatch):
    monkeypatch.setenv("SHOPIFY_ADMIN_TOKEN", "shpat_old")
    calls = fake_shopify(monkeypatch, [])
    shopify_admin.graphql("{ shop { name } }")
    assert calls["token"] == 0 and calls["api"] == ["shpat_old"]
