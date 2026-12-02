from datetime import datetime
from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=12000)
    task_id: int | None = None


class ChatTurn(BaseModel):
    id: int
    run_id: int
    role: str
    content: str
    created_at: datetime

    model_config = {"from_attributes": True}


class ChatResponse(BaseModel):
    run_id: int
    conversation_title: str
    model: str
    reply: str
    memory_messages_used: int
    context_original_tokens: int
    context_sent_tokens: int
    context_reduction_pct: float
    recent_messages: int
    recalled_exchanges: int
    condensed_exchanges: int
    dropped_exchanges: int
    pinned: bool
    summary_used: bool
    summary_updated: bool


class MemoryResponse(BaseModel):
    conversation_id: int
    agent_id: int
    messages: list[ChatTurn]


class MemorySummaryResponse(BaseModel):
    conversation_id: int
    agent_id: int
    summary: str
    summarized_through_id: int
    source_message_count: int
    source_chars: int
    summary_chars: int
    reduction_pct: float


class ConversationCreate(BaseModel):
    agent_id: int
    title: str | None = Field(default=None, max_length=200)


class ConversationRename(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class ConversationInfo(BaseModel):
    id: int
    agent_id: int
    title: str
    message_count: int
    preview: str
    created_at: datetime
    updated_at: datetime


class ContextStatus(BaseModel):
    conversation_id: int
    state: str  # "empty" | "verbatim" | "compressing"
    message: str
    message_count: int
    total_tokens: int
    unsummarized_messages: int
    unsummarized_tokens: int
    summarized_messages: int
    summary_tokens: int
    recent_limit_messages: int
    recent_limit_tokens: int
    token_budget: int
    summarizing: bool = False
    summary_trigger: str | None = None
    summary_error: str | None = None


class SummaryJobResponse(BaseModel):
    started: bool
    message: str
