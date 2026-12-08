"""Thin HTTP wrapper over graphiti-core. The provider key comes from this service's env only: never stored, never logged."""
import asyncio
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from functools import lru_cache
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

TIMEOUT_S = 120

# shortcut: static allowlists, extend when a provider adds a model (OpenRouter ids from its /api/v1/embeddings/models).
EMBEDDING_MODELS = {
    "gemini": {"gemini-embedding-001"},
    "openrouter": {"openai/text-embedding-3-small", "openai/text-embedding-3-large", "google/gemini-embedding-2"},
}


@dataclass(frozen=True)
class Settings:
    name: str  # "gemini" | "openrouter"
    api_key: str = field(repr=False)
    llm_model: str
    small_llm_model: str
    embedding_model: str
    ingest_concurrency: int = 3


def load_settings(env=os.environ) -> Settings:
    """Server-held provider config. EVE_PROVIDER=google -> Gemini, anything else -> OpenRouter. Fails fast without a key."""
    if env.get("EVE_PROVIDER") == "google":
        name, var = "gemini", "GEMINI_API_KEY"
        models = ("gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-embedding-001")
    else:
        name, var = "openrouter", "OPENROUTER_API_KEY"
        models = (env.get("OPENROUTER_MODEL") or "google/gemini-3.5-flash", "google/gemini-3.5-flash-lite", "openai/text-embedding-3-small")
    if not env.get(var):
        raise RuntimeError(f"{var} is not set (required when the memory provider is {name})")
    if models[2] not in EMBEDDING_MODELS[name]:
        raise RuntimeError(f"embedding model '{models[2]}' is not supported for provider '{name}'")
    return Settings(name, env[var], *models, ingest_concurrency=int(env.get("GRAPHITI_INGEST_CONCURRENCY") or 3))


class IngestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # a stray `provider` from an old caller is a 422, not silently ignored
    group_id: str = Field(min_length=1, pattern=r"^[A-Za-z0-9_-]+$")
    content: str = Field(min_length=1)


class SearchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    group_id: str = Field(min_length=1, pattern=r"^[A-Za-z0-9_-]+$")
    query: str = Field(min_length=1)
    limit: int = Field(default=10, ge=1, le=50)


def create_app(make_graphiti, pins, settings: Settings) -> FastAPI:
    app = FastAPI(title="appmem graphiti")
    ingest_slots = asyncio.Semaphore(settings.ingest_concurrency)  # ingest runs several LLM calls; cap them (search is cheap)

    async def run(coro_fn):
        g = make_graphiti(settings)
        try:
            return await asyncio.wait_for(coro_fn(g), TIMEOUT_S)
        except asyncio.TimeoutError:
            raise HTTPException(504, "memory operation timed out")
        except HTTPException:
            raise
        except Exception as e:  # provider/graph errors: surface a sanitized message only
            raise HTTPException(502, str(e).replace(settings.api_key, "[redacted]")[:500])
        finally:
            await g.close()

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.post("/ingest")
    async def ingest(body: IngestIn):
        pinned = await pins.get(body.group_id)
        if pinned and pinned != settings.embedding_model:
            raise HTTPException(409, "group already uses a different embedding_model")

        async def go(g):
            return await g.add_episode(
                name=f"memory-{uuid4()}",
                episode_body=body.content,
                source_description="appmem",
                reference_time=datetime.now(timezone.utc),
                group_id=body.group_id,
                source=_text_source(),
            )

        async with ingest_slots:
            r = await run(go)
        # Pin only after success so a failed first ingest can't lock the group to a model.
        # shortcut: two concurrent first ingests with different models can both pass the check above; upgrade if that matters.
        if await pins.pin(body.group_id, settings.embedding_model) != settings.embedding_model:
            raise HTTPException(409, "group already uses a different embedding_model")
        return {"episode_id": r.episode.uuid, "nodes": len(r.nodes), "edges": len(r.edges), "facts": [e.fact for e in r.edges]}

    @app.post("/search")
    async def search(body: SearchIn):
        pinned = await pins.get(body.group_id)
        if pinned and pinned != settings.embedding_model:
            raise HTTPException(409, "group already uses a different embedding_model")
        edges = await run(lambda g: g.search(body.query, group_ids=[body.group_id], num_results=body.limit))
        return {"results": [
            {
                "uuid": e.uuid, "name": e.name, "fact": e.fact, "episodes": e.episodes,
                "valid_at": e.valid_at, "invalid_at": e.invalid_at, "created_at": e.created_at, "expired_at": e.expired_at,
            }
            for e in edges
        ]}

    return app


def _text_source():
    from graphiti_core.nodes import EpisodeType

    return EpisodeType.text


# ---- real dependencies (built lazily so importing this module never touches FalkorDB) ----

class FalkorPins:
    """Embedding model per group, kept in a tiny side graph. MERGE makes first-write-wins atomic."""

    def __init__(self, client):
        self.graph = client.select_graph("appmem_meta")

    async def pin(self, group_id, model):
        r = await self.graph.query("MERGE (p:Pin {group_id: $g}) ON CREATE SET p.model = $m RETURN p.model", {"g": group_id, "m": model})
        return r.result_set[0][0]

    async def get(self, group_id):
        r = await self.graph.query("MATCH (p:Pin {group_id: $g}) RETURN p.model", {"g": group_id})
        return r.result_set[0][0] if r.result_set else None


@lru_cache
def _driver():
    from graphiti_core.driver.falkordb_driver import FalkorDriver

    return FalkorDriver(host=os.getenv("FALKORDB_HOST", "falkordb"), port=int(os.getenv("FALKORDB_PORT", "6379")), password=os.getenv("FALKORDB_PASSWORD") or None)


class _LazyPins:
    def __getattr__(self, name):
        return getattr(FalkorPins(_driver().client), name)


def _real_graphiti(p: Settings):
    from graphiti_core import Graphiti
    from graphiti_core.cross_encoder.client import CrossEncoderClient
    from graphiti_core.llm_client.config import LLMConfig

    class NoRerank(CrossEncoderClient):  # default reranker needs an OpenAI key; we don't use reranking
        async def rank(self, query, passages):
            return [(x, 1.0) for x in passages]

    # Graphiti's own small_model default is hardcoded and may be retired, so we always pass ours.
    if p.name == "gemini":
        from graphiti_core.embedder.gemini import GeminiEmbedder, GeminiEmbedderConfig
        from graphiti_core.llm_client.gemini_client import GeminiClient

        llm = GeminiClient(config=LLMConfig(api_key=p.api_key, model=p.llm_model, small_model=p.small_llm_model))
        emb = GeminiEmbedder(config=GeminiEmbedderConfig(api_key=p.api_key, embedding_model=p.embedding_model))
    else:
        from graphiti_core.embedder.openai import OpenAIEmbedder, OpenAIEmbedderConfig
        from graphiti_core.llm_client.openai_generic_client import OpenAIGenericClient

        base = "https://openrouter.ai/api/v1"
        llm = OpenAIGenericClient(config=LLMConfig(api_key=p.api_key, model=p.llm_model, small_model=p.small_llm_model, base_url=base))
        emb = OpenAIEmbedder(config=OpenAIEmbedderConfig(api_key=p.api_key, base_url=base, embedding_model=p.embedding_model))
    return _Closing(Graphiti(graph_driver=_driver(), llm_client=llm, embedder=emb, cross_encoder=NoRerank()))


class _Closing:
    """Graphiti.close() would close the shared driver; per-request instances must not."""

    def __init__(self, g):
        self._g = g
        self.add_episode = g.add_episode
        self.search = g.search

    async def close(self):
        pass


app = create_app(_real_graphiti, _LazyPins(), load_settings())
