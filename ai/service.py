"""WeatherGPT AI service. Only the WeatherGPT server may call it.

POST   /v1/runs               start a run; answers with server-sent events
POST   /v1/runs/{id}/resume   go on after an interruption, or after a decision
DELETE /v1/runs/{id}          forget a run
GET    /health                is a model configured, is the state durable
"""
from __future__ import annotations

import asyncio
import hmac
import json
import logging
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from pydantic import BaseModel, Field

import settings as settings_module
from graph import Tools, build, total_usage
from llm import Llm, LlmError

logging.basicConfig(level=logging.INFO, format='{"level":"%(levelname)s","logger":"%(name)s","msg":"%(message)s"}')
# These libraries write addresses and request details at the info level.
for noisy in ("httpx", "httpcore", "openai"):
    logging.getLogger(noisy).setLevel(logging.WARNING)
log = logging.getLogger("weathergpt.ai")
UUID6_EPOCH = datetime(1582, 10, 15, tzinfo=timezone.utc)


class Start(BaseModel):
    run_id: uuid.UUID
    run_token: str = Field(max_length=2000)
    query: str = Field(min_length=1, max_length=1000)
    language: str = Field(pattern=r"^[a-z]{2}$")
    history: list[dict] = Field(default_factory=list, max_length=6)


class Resume(BaseModel):
    run_token: str = Field(max_length=2000)
    approved: bool | None = None


async def open_checkpoints(url: str | None):
    """PostgreSQL when there is one. Without it runs work, but a restart loses them, and /health says so."""
    if not url:
        return MemorySaver(), None, "memory"
    from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool

    pool = AsyncConnectionPool(url, min_size=0, max_size=4, open=False, timeout=15, kwargs={"autocommit": True, "prepare_threshold": None, "row_factory": dict_row}, check=AsyncConnectionPool.check_connection)
    try:
        await pool.open()
        saver = AsyncPostgresSaver(pool)
        await saver.setup()
        return saver, pool, "postgres"
    except Exception as e:
        log.error("PostgreSQL is not available, runs will not survive a restart: %s", type(e).__name__)
        await pool.close()
        return MemorySaver(), None, "memory"


async def forget_old(pool, days: int) -> int:
    """Checkpoints hold questions and places, so finished and abandoned runs are not kept for long."""
    if pool is None:
        return 0
    limit = datetime.now(timezone.utc) - timedelta(days=days)
    async with pool.connection() as c:
        rows = await (await c.execute("SELECT thread_id, max(checkpoint_id) AS last FROM checkpoints GROUP BY thread_id")).fetchall()
        # The id is a version 6 UUID, which holds the time it was made.
        old = [r["thread_id"] for r in rows if UUID6_EPOCH + timedelta(microseconds=_uuid6_time(r["last"]) / 10) < limit]
        for table in ("checkpoint_writes", "checkpoint_blobs", "checkpoints"):
            await c.execute(f"DELETE FROM {table} WHERE thread_id = ANY(%s)", (old,))
    return len(old)


def _uuid6_time(text: str) -> int:
    h = text.replace("-", "")
    return int(h[:12] + h[13:16], 16)


def create_app(s: settings_module.Settings | None = None, llm: Llm | None = None, tools: Tools | None = None, checkpointer=None) -> FastAPI:
    s = s or settings_module.load()
    llm = llm or Llm(s)
    tools = tools or Tools(s)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        saver, pool, kind = (checkpointer, None, "given") if checkpointer else await open_checkpoints(s.database_url)
        app.state.graph, app.state.saver, app.state.checkpoints = build(s, llm, tools, saver), saver, kind

        async def clean():
            while True:
                try:
                    n = await forget_old(pool, s.keep_days)
                    if n:
                        log.info("forgot %d old runs", n)
                except Exception as e:
                    log.warning("cleaning failed: %s", type(e).__name__)
                await asyncio.sleep(6 * 3600)

        job = asyncio.create_task(clean())
        if s.config_error:
            log.warning("No language model: %s", s.config_error)
        yield
        job.cancel()
        if pool:
            await pool.close()

    app = FastAPI(title="WeatherGPT AI service", version="4.0.0", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    def require_key(x_service_key: str = Header(default="")) -> None:
        # Without a key set nobody gets in: this service must never be open by accident.
        if not s.service_key or not hmac.compare_digest(x_service_key.encode(), s.service_key.encode()):
            raise HTTPException(401, {"code": "unauthorized", "message": "Missing or wrong service key."})

    def events(request: Request, run_id: str, token: str, given) -> StreamingResponse:
        graph = request.app.state.graph
        config = {"configurable": {"thread_id": run_id}, "recursion_limit": 40}
        line = lambda e: f"data: {json.dumps(e, ensure_ascii=False)}\n\n"

        async def produce():
            try:
                # Between two events a long model answer can be silent, and proxies close quiet connections.
                queue: asyncio.Queue = asyncio.Queue()

                async def work():
                    try:
                        async for e in graph.astream(given, config, context={"run_token": token}, stream_mode="custom", durability="sync"):
                            await queue.put(e)
                        await queue.put(None)
                    except Exception as e:
                        await queue.put(e)

                task = asyncio.create_task(work())
                try:
                    while True:
                        try:
                            e = await asyncio.wait_for(queue.get(), 15)
                        except asyncio.TimeoutError:
                            yield ": waiting\n\n"
                            continue
                        if e is None:
                            break
                        if isinstance(e, Exception):
                            raise e
                        yield line(e)
                finally:
                    task.cancel()
                state = await graph.aget_state(config)
                v = state.values
                if state.next == ("human_approval",):
                    yield line({"type": "waiting", "approval_id": v["approval_id"]})
                    return
                yield line({"type": "done", "outcome": v.get("outcome"), "usage": total_usage(v, llm)})
                await request.app.state.saver.adelete_thread(run_id)
            except LlmError as e:
                spent = (await graph.aget_state(config)).values
                yield line({"type": "error", "code": e.code, "message": e.message, "retry_after": e.retry_after, "usage": total_usage(spent, llm) if spent else None})
            except Exception as e:
                log.exception("run failed: %s", type(e).__name__)
                yield line({"type": "error", "code": "agent_failed", "message": "The agent stopped with an internal error."})

        return StreamingResponse(produce(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.post("/v1/runs", dependencies=[Depends(require_key)])
    async def start(r: Start, request: Request):
        try:
            llm.require()
        except LlmError as e:
            raise HTTPException(503, {"code": e.code, "message": e.message}) from None
        history = [{"role": h["role"], "content": str(h["content"])[:1200]} for h in r.history if h.get("role") in ("user", "assistant") and h.get("content")]
        return events(request, str(r.run_id), r.run_token, {"run_id": str(r.run_id), "query": r.query, "language": r.language, "history": history, "results": [], "turns": [], "usage": []})

    @app.post("/v1/runs/{run_id}/resume", dependencies=[Depends(require_key)])
    async def resume(run_id: uuid.UUID, r: Resume, request: Request):
        config = {"configurable": {"thread_id": str(run_id)}}
        state = await request.app.state.graph.aget_state(config)
        if not state.next:
            raise HTTPException(404, {"code": "nothing_to_resume", "message": "This run is finished or no longer stored. Please ask again."})
        if state.next == ("human_approval",):
            if r.approved is None:
                raise HTTPException(409, {"code": "decision_needed", "message": "This run waits for a decision."})
            return events(request, str(run_id), r.run_token, Command(resume=r.approved))
        return events(request, str(run_id), r.run_token, None)

    @app.delete("/v1/runs/{run_id}", dependencies=[Depends(require_key)])
    async def forget(run_id: uuid.UUID, request: Request) -> dict:
        await request.app.state.saver.adelete_thread(str(run_id))
        return {"deleted": True}

    @app.get("/health")
    async def health(request: Request) -> dict:
        return {"status": "ok", "llm": llm.status(), "checkpoints": request.app.state.checkpoints}

    return app


app = create_app()
