import asyncio
import os
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

# The service fails fast without a provider key, so give importing `main` one.
os.environ.setdefault("EVE_PROVIDER", "google")
os.environ.setdefault("GEMINI_API_KEY", "test-key-not-used")

import main

KEY = "sk-super-secret-key-123"
GEMINI_ENV = {"EVE_PROVIDER": "google", "GEMINI_API_KEY": KEY}
OPENROUTER_ENV = {"EVE_PROVIDER": "openrouter", "OPENROUTER_API_KEY": KEY}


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
        self.running = 0
        self.peak = 0

    async def add_episode(self, **kw):
        self.calls.append(("add", kw))
        self.running += 1
        self.peak = max(self.peak, self.running)
        try:
            if self.behavior:
                await self.behavior()
        finally:
            self.running -= 1
        return SimpleNamespace(episode=SimpleNamespace(uuid="ep-1"), nodes=[1, 2], edges=[SimpleNamespace(fact="User likes concise reports")])

    async def search(self, query, group_ids, num_results=10):
        self.calls.append(("search", {"query": query, "group_ids": group_ids}))
        return [SimpleNamespace(uuid="e1", name="LIKES", fact="User likes concise reports", valid_at=None, invalid_at=None, created_at=None, expired_at=None, episodes=["ep-1"])]

    async def close(self):
        pass


def make_client(env=GEMINI_ENV, g=None, pins=None):
    g, pins = g or FakeGraphiti(), pins or FakePins()
    seen = []

    def factory(settings):
        seen.append(settings)
        return g

    client = TestClient(main.create_app(factory, pins, main.load_settings(env)))
    return SimpleNamespace(client=client, g=g, pins=pins, seen=seen)


@pytest.fixture
def ctx():
    return make_client()


def ingest(c, **kw):
    return c.post("/ingest", json={"group_id": "app_a", "content": "hi", **kw})


# ---- settings come from the service's own env ----

def test_gemini_settings_from_env():
    s = main.load_settings(GEMINI_ENV)
    assert (s.name, s.api_key) == ("gemini", KEY)
    assert (s.llm_model, s.small_llm_model, s.embedding_model) == ("gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-embedding-001")


def test_anything_but_google_is_openrouter_with_optional_model_override():
    s = main.load_settings(OPENROUTER_ENV)
    assert (s.name, s.api_key) == ("openrouter", KEY)
    assert (s.llm_model, s.small_llm_model, s.embedding_model) == ("google/gemini-3.5-flash", "google/gemini-3.5-flash-lite", "openai/text-embedding-3-small")
    assert main.load_settings({**OPENROUTER_ENV, "OPENROUTER_MODEL": "x/y"}).llm_model == "x/y"
    assert main.load_settings({"EVE_PROVIDER": "", "OPENROUTER_API_KEY": KEY}).name == "openrouter"


@pytest.mark.parametrize("env,var", [({"EVE_PROVIDER": "google"}, "GEMINI_API_KEY"), ({"EVE_PROVIDER": "openrouter"}, "OPENROUTER_API_KEY"), ({"GEMINI_API_KEY": ""}, "OPENROUTER_API_KEY")])
def test_missing_key_fails_fast_naming_the_variable(env, var):
    with pytest.raises(RuntimeError) as e:
        main.load_settings(env)
    assert var in str(e.value)


def test_settings_repr_hides_the_key():
    assert KEY not in repr(main.load_settings(GEMINI_ENV))


def test_embedding_model_must_be_on_the_allowlist(monkeypatch):
    monkeypatch.setitem(main.EMBEDDING_MODELS, "gemini", set())
    with pytest.raises(RuntimeError, match="gemini-embedding-001"):
        main.load_settings(GEMINI_ENV)


def test_concurrency_defaults_to_3_and_reads_env():
    assert main.load_settings(GEMINI_ENV).ingest_concurrency == 3
    assert main.load_settings({**GEMINI_ENV, "GRAPHITI_INGEST_CONCURRENCY": "2"}).ingest_concurrency == 2


# ---- requests no longer carry a provider ----

def test_ingest_needs_no_provider_and_passes_group_id(ctx):
    r = ingest(ctx.client)
    assert r.status_code == 200
    assert r.json() == {"episode_id": "ep-1", "nodes": 2, "edges": 1, "facts": ["User likes concise reports"]}
    assert ctx.g.calls[0][1]["group_id"] == "app_a"
    assert ctx.g.calls[0][1]["episode_body"] == "hi"
    assert ctx.seen[0].api_key == KEY  # the factory receives the server-held settings


def test_a_request_still_sending_provider_is_422(ctx):
    p = {"name": "gemini", "api_key": "caller-key", "llm_model": "m", "small_llm_model": "s", "embedding_model": "e"}
    assert ingest(ctx.client, provider=p).status_code == 422
    assert ctx.client.post("/search", json={"group_id": "app_a", "query": "q", "provider": p}).status_code == 422
    assert ctx.g.calls == []


def test_empty_fields_422(ctx):
    assert ingest(ctx.client, content="").status_code == 422
    assert ctx.client.post("/search", json={"group_id": "app_a", "query": ""}).status_code == 422


def test_embedding_model_pinned_per_group_across_provider_switch():
    pins = FakePins()
    assert ingest(make_client(GEMINI_ENV, pins=pins).client).status_code == 200
    switched = make_client(OPENROUTER_ENV, pins=pins).client
    assert ingest(switched).status_code == 409
    assert ingest(switched, group_id="app_b").status_code == 200  # a different group is free
    assert switched.post("/search", json={"group_id": "app_a", "query": "q"}).status_code == 409


def test_search_ok(ctx):
    ingest(ctx.client)
    r = ctx.client.post("/search", json={"group_id": "app_a", "query": "prefs"})
    assert r.status_code == 200
    res = r.json()["results"][0]
    assert res["fact"] == "User likes concise reports" and res["uuid"] == "e1" and res["episodes"] == ["ep-1"]
    assert ctx.g.calls[-1][1]["group_ids"] == ["app_a"]


def test_search_empty_group_has_no_pin_and_works(ctx):
    assert ctx.client.post("/search", json={"group_id": "app_new", "query": "q"}).status_code == 200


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


# ---- ingest concurrency cap ----

def test_ingest_concurrency_is_capped():
    async def slow():
        await asyncio.sleep(0.05)

    g = FakeGraphiti(behavior=slow)
    client = make_client({**GEMINI_ENV, "GRAPHITI_INGEST_CONCURRENCY": "2"}, g=g).client

    async def run():
        import httpx

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app), base_url="http://t") as c:
            rs = await asyncio.gather(*[c.post("/ingest", json={"group_id": f"app_{i}", "content": "x"}) for i in range(6)])
        assert all(r.status_code == 200 for r in rs)

    asyncio.run(run())
    assert g.peak == 2


def test_search_is_not_capped():
    g = FakeGraphiti()
    orig = g.search

    async def slow_search(*a, **kw):
        g.running += 1
        g.peak = max(g.peak, g.running)
        await asyncio.sleep(0.05)
        g.running -= 1
        return await orig(*a, **kw)

    g.search = slow_search
    client = make_client({**GEMINI_ENV, "GRAPHITI_INGEST_CONCURRENCY": "1"}, g=g).client

    async def run():
        import httpx

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app), base_url="http://t") as c:
            await asyncio.gather(*[c.post("/search", json={"group_id": "app_a", "query": "q"}) for _ in range(4)])

    asyncio.run(run())
    assert g.peak > 1


# ---- real client wiring ----

@pytest.mark.parametrize("env", [GEMINI_ENV, OPENROUTER_ENV])
def test_small_model_comes_from_settings(monkeypatch, env):
    # Graphiti's own default small model is retired/unpredictable; we always pass ours.
    s = main.load_settings(env)
    captured = {}
    monkeypatch.setattr(main, "_driver", lambda: object())
    import graphiti_core

    class Fake:
        add_episode = search = None

        def __init__(self, graph_driver, llm_client, **kw):
            captured["cfg"] = llm_client.config

    monkeypatch.setattr(graphiti_core, "Graphiti", Fake)
    main._real_graphiti(s)
    assert captured["cfg"].model == s.llm_model
    assert captured["cfg"].small_model == s.small_llm_model != s.llm_model
