"""The Shopify client itself (GraphQL mocked)."""
import pytest

import shopify_admin


@pytest.fixture(autouse=True)
def env(monkeypatch):
    monkeypatch.setenv("SHOPIFY_STORE_DOMAIN", "https://astro.myshopify.com/")
    monkeypatch.setenv("SHOPIFY_ADMIN_TOKEN", "shpat_test")


def test_configured_and_domain_cleanup(monkeypatch):
    assert shopify_admin.configured()
    assert shopify_admin._domain() == "astro.myshopify.com"
    monkeypatch.setenv("SHOPIFY_ADMIN_TOKEN", "")
    assert not shopify_admin.configured()
    with pytest.raises(shopify_admin.ShopifyError):
        shopify_admin.graphql("{ shop { name } }")


def test_order_gid():
    assert shopify_admin.order_gid("123") == "gid://shopify/Order/123"
    assert shopify_admin.order_gid("gid://shopify/Order/9") == "gid://shopify/Order/9"


def state(**kw):
    base = {"displayFinancialStatus": "PENDING", "displayFulfillmentStatus": "UNFULFILLED", "cancelledAt": None,
            "shippingAddress": {"firstName": "Ali", "lastName": "Asad", "address1": "Old line", "address2": None,
                                "city": "Multan", "zip": None, "phone": "03058204488", "provinceCode": None,
                                "countryCodeV2": "PK", "company": None}}
    base.update(kw)
    return base


def test_update_address_keeps_name_phone_country(monkeypatch):
    sent = {}

    def fake_graphql(query, variables=None, timeout=15):
        if "orderUpdate" in query:
            sent.update(variables)
            return {"orderUpdate": {"order": {"shippingAddress": {}}, "userErrors": []}}
        return {"order": state()}
    monkeypatch.setattr(shopify_admin, "graphql", fake_graphql)
    shopify_admin.update_shipping_address("1", {"address1": "House 5, Street 9", "city": "Multan Cantt"})
    addr = sent["input"]["shippingAddress"]
    assert addr == {"firstName": "Ali", "lastName": "Asad", "address1": "House 5, Street 9",
                    "city": "Multan Cantt", "phone": "03058204488", "countryCode": "PK"}
    assert sent["input"]["id"] == "gid://shopify/Order/1"


def test_update_address_refuses_fulfilled_or_cancelled(monkeypatch):
    monkeypatch.setattr(shopify_admin, "graphql",
                        lambda q, v=None, timeout=15: {"order": state(displayFulfillmentStatus="FULFILLED")})
    with pytest.raises(shopify_admin.ShopifyError):
        shopify_admin.update_shipping_address("1", {"address1": "x"})
    monkeypatch.setattr(shopify_admin, "graphql",
                        lambda q, v=None, timeout=15: {"order": state(cancelledAt="2026-12-01T00:00:00Z")})
    with pytest.raises(shopify_admin.ShopifyError):
        shopify_admin.update_shipping_address("1", {"address1": "x"})


def test_update_address_user_errors_raise(monkeypatch):
    def fake_graphql(query, variables=None, timeout=15):
        if "orderUpdate" in query:
            return {"orderUpdate": {"userErrors": [{"field": ["address1"], "message": "is invalid"}]}}
        return {"order": state()}
    monkeypatch.setattr(shopify_admin, "graphql", fake_graphql)
    with pytest.raises(shopify_admin.ShopifyError, match="is invalid"):
        shopify_admin.update_shipping_address("1", {"address1": "x"})


def test_mark_as_paid_skips_already_paid(monkeypatch):
    calls = []

    def fake_graphql(query, variables=None, timeout=15):
        calls.append(query)
        return {"order": state(displayFinancialStatus="PAID")}
    monkeypatch.setattr(shopify_admin, "graphql", fake_graphql)
    shopify_admin.mark_as_paid("1")
    assert not any("orderMarkAsPaid" in q for q in calls)


def test_mark_as_paid_runs_mutation(monkeypatch):
    calls = []

    def fake_graphql(query, variables=None, timeout=15):
        calls.append(query)
        if "orderMarkAsPaid" in query:
            return {"orderMarkAsPaid": {"order": {"displayFinancialStatus": "PAID"}, "userErrors": []}}
        return {"order": state()}
    monkeypatch.setattr(shopify_admin, "graphql", fake_graphql)
    shopify_admin.mark_as_paid("1")
    assert any("orderMarkAsPaid" in q for q in calls)


def test_mark_as_paid_refuses_cancelled(monkeypatch):
    monkeypatch.setattr(shopify_admin, "graphql",
                        lambda q, v=None, timeout=15: {"order": state(cancelledAt="2026-12-01T00:00:00Z")})
    with pytest.raises(shopify_admin.ShopifyError):
        shopify_admin.mark_as_paid("1")


def test_find_order_by_name_requires_exact_match(monkeypatch):
    monkeypatch.setattr(shopify_admin, "graphql", lambda q, v=None, timeout=15: {
        "orders": {"nodes": [{"id": "gid://shopify/Order/9", "legacyResourceId": "9", "name": "#220521"}]}})
    assert shopify_admin.find_order_id_by_name("22052") is None
    monkeypatch.setattr(shopify_admin, "graphql", lambda q, v=None, timeout=15: {
        "orders": {"nodes": [{"id": "gid://shopify/Order/9", "legacyResourceId": "9", "name": "#22052"}]}})
    assert shopify_admin.find_order_id_by_name("22052") == "9"


def test_tag_user_errors_raise(monkeypatch):
    monkeypatch.setattr(shopify_admin, "graphql",
                        lambda q, v=None, timeout=15: {"tagsAdd": {"userErrors": [{"message": "not found"}]}})
    with pytest.raises(shopify_admin.ShopifyError):
        shopify_admin.add_tags("1", ["READY"])


def test_http_errors_become_friendly_messages(monkeypatch):
    class R:
        status_code = 401

        def json(self):
            return {}
    monkeypatch.setattr(shopify_admin.requests, "post", lambda *a, **k: R())
    with pytest.raises(shopify_admin.ShopifyError, match="token"):
        shopify_admin.graphql("{ shop { name } }")
