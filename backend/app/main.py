from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from sqlalchemy import inspect, text
from app.core.config import settings
from app.db.session import get_db
from app.api.auth import router as auth_router
from app.api.agents import router as agents_router
from app.api.tasks import router as tasks_router
from app.api.runs import router as runs_router
from app.api.events import router as events_router
from app.api.logs import router as logs_router
from app.api.metrics import router as metrics_router
from app.api.alerts import router as alerts_router
from app.api.audit import router as audit_router
from app.api.analytics import router as analytics_router
from app.api.errors import router as errors_router
from app.api.chat import router as chat_router
from app.models.memory import AgentMemory, AgentMemorySummary, Conversation
from app.db.session import engine

app = FastAPI(
    title=settings.APP_NAME,
    openapi_url=f"{settings.API_V1_STR}/openapi.json",
    debug=settings.DEBUG,
)

# CORS: only the origins listed in BACKEND_CORS_ORIGINS may call the API from a browser.
if settings.BACKEND_CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[str(origin) for origin in settings.BACKEND_CORS_ORIGINS],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

# Mount routers (every router carries its own API_V1_STR prefix)
app.include_router(auth_router)
app.include_router(agents_router)
app.include_router(tasks_router)
app.include_router(runs_router)
app.include_router(events_router)
app.include_router(logs_router)
app.include_router(metrics_router)
app.include_router(alerts_router)
app.include_router(audit_router)
app.include_router(analytics_router)
app.include_router(errors_router)
app.include_router(chat_router)


@app.on_event("startup")
def ensure_agent_memory_table():
    """Create/upgrade the memory tables for installations bootstrapped before these features."""
    Conversation.__table__.create(bind=engine, checkfirst=True)
    AgentMemory.__table__.create(bind=engine, checkfirst=True)
    AgentMemorySummary.__table__.create(bind=engine, checkfirst=True)
    with engine.begin() as conn:
        if "deleted_at" not in {c["name"] for c in inspect(conn).get_columns("agents")}:
            conn.execute(text("ALTER TABLE agents ADD COLUMN deleted_at DATETIME NULL"))
        columns = {c["name"] for c in inspect(conn).get_columns("agent_memory")}
        if "conversation_id" not in columns:
            conn.execute(text(
                "ALTER TABLE agent_memory ADD COLUMN conversation_id INT NULL, "
                "ADD CONSTRAINT fk_agent_memory_conversation FOREIGN KEY (conversation_id) "
                "REFERENCES conversations(id) ON DELETE CASCADE, "
                "ADD INDEX idx_agent_memory_conversation (conversation_id, id)"
            ))
        # Legacy messages (one implicit chat per agent) become one conversation per agent.
        legacy_agents = conn.execute(text(
            "SELECT m.agent_id, a.user_id, MIN(m.created_at) FROM agent_memory m "
            "JOIN agents a ON a.id = m.agent_id WHERE m.conversation_id IS NULL GROUP BY m.agent_id, a.user_id"
        )).all()
        for agent_id, user_id, first_at in legacy_agents:
            summary = conn.execute(text(
                "SELECT summary, summarized_through_id FROM agent_memory_summaries WHERE agent_id = :a"
            ), {"a": agent_id}).first()
            result = conn.execute(text(
                "INSERT INTO conversations (user_id, agent_id, title, summary, summarized_through_id, created_at) "
                "VALUES (:u, :a, 'Previous conversation', :s, :t, :c)"
            ), {"u": user_id, "a": agent_id, "s": summary[0] if summary else "",
                "t": summary[1] if summary else 0, "c": first_at})
            conn.execute(text(
                "UPDATE agent_memory SET conversation_id = :c WHERE agent_id = :a AND conversation_id IS NULL"
            ), {"c": result.lastrowid, "a": agent_id})


@app.get("/health", tags=["System"])
def health_check(db: Session = Depends(get_db)):
    """Health check endpoint confirming backend service status and database ping."""
    try:
        db.execute(text("SELECT 1"))
        db_status = "connected"
    except Exception:
        db_status = "unavailable"

    return {
        "status": "healthy",
        "app": settings.APP_NAME,
        "environment": "development" if settings.DEBUG else "production",
        "database": db_status,
    }
