import asyncio
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import main

KEY = "sk-super-secret-key-123"


def provider(**kw):
    return {"name": "gemini", "api_key": KEY, "llm_model": "gemini-3.5-flash", "small_llm_model": "gemini-3.5-flash-lite", "embedding_model": "gemini-embedding-001", **kw}


class FakePins:
    def __init__(self):
        self.d = {}

    async def pin(self, group_id, model):  # atomic "set if absent, return current"
        return self.d.setdefault(group_id, model)

    async def get(self, group_id):
        return self.d.get(group_id)


class FakeGraphiti:
    def __init__(self, behavior=None):
        self.calls = []
        self.behavior = behavior

    async def add_episode(self, **kw):
        self.calls.append(("add", kw))
        if self.behavior:
            await self.behavior()
        return SimpleNamespace(episode=SimpleNamespace(uuid="ep-1"), nodes=[1, 2], edges=[SimpleNamespace(fact="User likes concise reports")])

    async def search(self, query, group_ids, num_results=10):
        self.calls.append(("search", {"query": query, "group_ids": group_ids}))
        return [SimpleNamespace(uuid="e1", name="LIKES", fact="User likes concise reports", valid_at=None, invalid_at=None, created_at=None, expired_at=None, episodes=["ep-1"])]

    async def close(self):
        pass


@pytest.fixture
def ctx():
    g, pins = FakeGraphiti(), FakePins()
    seen = []

    def factory(p):
        seen.append(p)
        return g

    client = TestClient(main.create_app(factory, pins))
    return SimpleNamespace(client=client, g=g, pins=pins, seen=seen)


def ingest(c, **kw):
    return c.post("/ingest", json={"group_id": "app_a", "content": "hi", "provider": provider(), **kw})


def test_ingest_ok_passes_group_id_and_returns_result(ctx):
    r = ingest(ctx.client)
    assert r.status_code == 200
    assert r.json() == {"episode_id": "ep-1", "nodes": 2, "edges": 1, "facts": ["User likes concise reports"]}
    assert ctx.g.calls[0][1]["group_id"] == "app_a"
    assert ctx.g.calls[0][1]["episode_body"] == "hi"


def test_unknown_embedding_model_422(ctx):
    r = ingest(ctx.client, provider=provider(embedding_model="made-up"))
    assert r.status_code == 422 and ctx.g.calls == []


def test_openrouter_allowlist(ctx):
    ok = ingest(ctx.client, provider=provider(name="openrouter", llm_model="google/gemini-2.5-flash", embedding_model="openai/text-embedding-3-small"))
    assert ok.status_code == 200
    # gemini embedding id is not valid for openrouter
    bad = ingest(ctx.client, group_id="app_b", provider=provider(name="openrouter", embedding_model="gemini-embedding-001"))
    assert bad.status_code == 422


def test_unknown_provider_and_empty_fields_422(ctx):
    assert ingest(ctx.client, provider=provider(name="openai")).status_code == 422
    assert ingest(ctx.client, provider=provider(llm_model="")).status_code == 422
    assert ingest(ctx.client, content="").status_code == 422


def test_embedding_model_pinned_per_group(ctx):
    assert ingest(ctx.client).status_code == 200
    other = provider(name="openrouter", llm_model="x/y", embedding_model="openai/text-embedding-3-small")
    assert ingest(ctx.client, provider=other).status_code == 409
    # a different group is free to choose another model
    assert ingest(ctx.client, group_id="app_b", provider=other).status_code == 200


def test_search_ok_and_pin_mismatch(ctx):
    ingest(ctx.client)
    body = {"group_id": "app_a", "query": "prefs", "provider": provider()}
    r = ctx.client.post("/search", json=body)
    assert r.status_code == 200
    res = r.json()["results"][0]
    assert res["fact"] == "User likes concise reports" and res["uuid"] == "e1" and res["episodes"] == ["ep-1"]
    assert ctx.g.calls[-1][1]["group_ids"] == ["app_a"]
    bad = {**body, "provider": provider(name="openrouter", embedding_model="openai/text-embedding-3-small")}
    assert ctx.client.post("/search", json=bad).status_code == 409


def test_search_empty_group_has_no_pin_and_works(ctx):
    r = ctx.client.post("/search", json={"group_id": "app_new", "query": "q", "provider": provider()})
    assert r.status_code == 200


def test_provider_error_is_502_and_redacts_key(ctx):
    async def boom():
        raise RuntimeError(f"401 invalid api key {KEY} for model")

    ctx.g.behavior = boom
    r = ingest(ctx.client)
    assert r.status_code == 502
    assert KEY not in r.text and "[redacted]" in r.text


def test_timeout_is_504(ctx, monkeypatch):
    async def slow():
        await asyncio.sleep(1)

    ctx.g.behavior = slow
    monkeypatch.setattr(main, "TIMEOUT_S", 0.05)
    assert ingest(ctx.client).status_code == 504


def test_key_never_logged(ctx, caplog):
    caplog.set_level("DEBUG")

    async def boom():
        raise RuntimeError(f"bad {KEY}")

    ctx.g.behavior = boom
    ingest(ctx.client)
    assert KEY not in caplog.text


def test_health(ctx):
    assert ctx.client.get("/health").json() == {"status": "ok"}


def test_failed_ingest_does_not_pin_embedding_model(ctx):
    async def boom():
        raise RuntimeError("provider down")

    ctx.g.behavior = boom
    assert ingest(ctx.client).status_code == 502
    assert ctx.pins.d == {}
    # the caller can retry with a different embedding model
    ctx.g.behavior = None
    other = provider(name="openrouter", llm_model="x/y", embedding_model="openai/text-embedding-3-small")
    assert ingest(ctx.client, provider=other).status_code == 200


@pytest.mark.parametrize("p", [
    main.Provider(**provider()),
    main.Provider(**provider(name="openrouter", llm_model="google/gemini-3.5-flash", small_llm_model="google/gemini-3.5-flash-lite", embedding_model="openai/text-embedding-3-small")),
])
def test_small_model_comes_from_request(monkeypatch, p):
    # Graphiti's own default small model is retired/unpredictable; we never pick one for the caller.
    captured = {}
    monkeypatch.setattr(main, "_driver", lambda: object())
    import graphiti_core

    class Fake:
        add_episode = search = None

        def __init__(self, graph_driver, llm_client, **kw):
            captured["cfg"] = llm_client.config

    monkeypatch.setattr(graphiti_core, "Graphiti", Fake)
    main._real_graphiti(p)
    assert captured["cfg"].model == p.llm_model
    assert captured["cfg"].small_model == p.small_llm_model != p.llm_model


def test_small_llm_model_is_required(ctx):
    body = provider()
    del body["small_llm_model"]
    assert ingest(ctx.client, provider=body).status_code == 422
    assert ctx.client.post("/search", json={"group_id": "app_a", "query": "q", "provider": body}).status_code == 422
