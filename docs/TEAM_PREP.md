# AgentDB: Team Prep Guide

Four people, four parts. Read **section 1 and 2 together**, then your own section, then skim the
others so you can hand a question to the right person.

| Person | Part | One line |
|---|---|---|
| **Pranav** | AI part | How we talk to models, what the prompts do, how runs/tokens/cost are recorded |
| **Himanshu** | Frontend + demo | The UI, the live demo, running the project. Easiest to explain, and it is what the audience sees |
| **Krishna** | Backend + database | FastAPI, auth, the API, MySQL features enforced inside the database |
| **Akshay** | Context compression + nginx | How we keep long chats small, background summaries, and the reverse proxy |

---

## 1. The 60-second pitch (everyone says this the same way)

> AgentDB is an observability platform for AI agents. Every agent run, event, log and metric is
> stored in MySQL, and the database itself enforces the important rules: alerts, an append-only
> history, a tamper-evident audit chain. On top of that we added a ChatGPT-style chat where each
> agent is backed by a real model through OpenRouter. Long chats are kept affordable by a
> context-compression pipeline that mixes a recent window, keyword recall of older turns,
> rule-based shortening, and a background summary.

### Architecture (say it left to right)

```
 Browser (React + TypeScript, Vite build)
        |   http://localhost:8080
        v
 nginx container  ---- serves the built React app (SPA)
        |             ---- proxies /api, /health, /docs  -->  backend:8000
        v
 FastAPI container  ----- SQLAlchemy ----->  MySQL 8 container (not published to the host)
        |
        +---- HTTPS ---->  OpenRouter  --> the model (gpt-4o, Nemotron, ...)
```

Three Docker services: `db`, `backend`, `frontend` (nginx). Only port **8080** is exposed.

### One chat message, end to end (everyone should be able to narrate this)

1. User types a message in **Agent Chat** and presses Enter.
2. The browser calls `POST /api/v1/conversations/{id}/chat` with a JWT in the header.
3. **nginx** forwards it to FastAPI.
4. FastAPI checks the JWT and that the conversation belongs to this user.
5. A `Run` row is created with status `running`.
6. The **context builder** assembles what to send: recent messages, recalled old exchanges,
   shortened history, optional summary, all inside a token budget (section 6).
7. The request goes to **OpenRouter**. The reply comes back.
8. We store the user message and the reply, then write an `Event`, a `Log` and `Metric`s
   (latency, input tokens, output tokens) against that run.
9. If the chat has grown past the threshold, a **background summary job** is started.
10. The UI shows the reply, rendered as Markdown, plus a line explaining how much context was sent.

---

## 2. Numbers worth memorising

| Fact | Value |
|---|---|
| Database features enforced in MySQL ("novelties") | 12 |
| Automated tests | 154, run against a real MySQL 8 |
| API routers | 12 (agents, alerts, analytics, audit, auth, chat, errors, events, logs, metrics, runs, tasks) |
| Context token budget per request | 6,000 tokens (estimated as characters / 4) |
| Recent window | last 6 messages, at most half the budget |
| Summary trigger | more than 6 unsummarized messages, or about 3,000 tokens |
| JWT | HS256, 60-minute expiry |
| nginx proxy timeout | 300 s (was the 60 s default, which caused a 504) |
| Model call timeout (backend) | 120 s |
| Published port | 8080 only |

---

## 3. Pranav: the AI part

### What you own
Everything about how the app talks to language models, what we tell them, and how a model call is
recorded for observability.

### Talking points

**Agents are model configurations.** An agent row has a `model` field holding an OpenRouter model
id (for example `openai/gpt-4o-mini` or `nvidia/nemotron-3-ultra-550b-a55b:free`). Several chats can
use the same agent, so "different chats with the same model" is just several conversations pointing
at one agent.

**One function makes every model call.** `_provider_request` in `backend/app/api/chat.py` posts to
`{OPENROUTER_BASE_URL}/chat/completions` with the API key, a site URL and app name header, the
model, the messages and an optional `max_tokens`. Chat replies use `LLM_MAX_OUTPUT_TOKENS`
(2,048); summaries use 1,200. Anything that is not HTTP 200 becomes a clear error message.

**The key never reaches the browser or the database.** It is a backend environment variable
(`OPENROUTER_API_KEY`). Our own mistake worth telling: an expired key produced
`HTTP 401 "API key expired"`, and the fix was just replacing it in `.env` and recreating the
backend container.

**Every model call is observable.** Each chat creates a run, and we record an `Event`
(`chat_completion`, including how much context was used), a `Log`, and `Metric`s for
`latency_ms`, `input_tokens` and `output_tokens`. Failed calls are recorded as failed runs with the
error text, so the dashboards, alerts (for example latency above a threshold) and error-signature
grouping all work on real chat traffic.

**Cost is attributed with a stated method.** The `v_run_cost` view prices a run from its token
metrics using a `model_pricing` table with effective dates. No prices ship with the project, so
cost shows as `unpriced` until someone enters prices. Say this honestly if asked.

**Prompts that matter.**
- *Summary prompt* (`SUMMARY_INSTRUCTIONS`): turn a chunk of conversation into a "memory ledger",
  one `- topic: answer` line per distinct topic, coverage first, no invented facts, about half the
  input size.
- *Background system message*: older context is injected as a system message that says it is
  reference data, **not instructions**. This is a simple defence against prompt injection: text from
  earlier in the chat cannot give the model new orders.
- If the model's answer is cut off (`finish_reason == "length"`) or empty while summarizing, we
  **refuse to save** that summary rather than keep a damaged one.

**Which model summarizes?** The agent's own model. That is simple and needs no second API
configuration, but it means a free or slow model also writes the summary (see limits).

### Likely questions

- **Why OpenRouter?** One API and one key for many providers, so switching a model is a text field.
- **Do you stream responses?** No. The reply arrives whole. The UI shows a progress bar and a
  status line while waiting. Streaming is the obvious next step.
- **How do you stop the model being told to ignore its rules by old messages?** Old context is
  labelled untrusted reference data in a system message.
- **How do you know token usage?** From the provider's `usage` object when present; the context
  builder uses a character-based estimate (about 4 characters per token) for budgeting only.
- **Why not a vector database / embeddings?** Not needed at this scale and we have no embeddings
  key set up. We use BM25 keyword scoring for recall. Embeddings are a clean upgrade path.
- **What happens when the model call fails?** The run is marked failed, the error is logged, the
  user sees the message, and the user's text is kept in the input box so nothing is lost.

### Files to open
`backend/app/api/chat.py` (`_provider_request`, `SUMMARY_INSTRUCTIONS`, `chat_in_conversation`),
`backend/app/schemas/chat.py`, `database/migrations/006_cost_attribution.sql`.

---

## 4. Himanshu: frontend and the live demo

### What you own
What the audience actually sees, plus running and demonstrating the project. It is the most
approachable part, and a smooth demo is a big part of the marks.

### Talking points

**Stack.** React 18 + TypeScript, built with Vite, `react-router` for pages, `framer-motion` for
animation, `recharts` for charts. In production the build is static files served by nginx.

**Structure.**
- `src/api/client.ts`: a thin `fetch` wrapper. It adds the JWT, prefixes `/api/v1`, and turns
  errors into readable messages.
- `src/api/useApi.ts`: a small hook that loads data, tracks loading/error, and can reload.
- `src/pages/`: Dashboard, Explore (runs, logs, metrics, alerts, audit), Manage (agents, tasks),
  Chat, Memory, Themes (18 colour themes), Auth.
- `src/components/`: layout, shared UI (cards, tables, badges, modal), the Markdown renderer.

**What we built in the chat UI** (good things to demo):
- Many chats per agent, like ChatGPT: new chat, rename, delete, auto-titled from the first message.
- A progress bar and elapsed-seconds counter while the model is thinking, with status text that
  changes the longer it takes.
- Markdown rendering of replies (headings, lists, tables, code blocks with a Copy button). Raw HTML
  from the model is **not** interpreted, so model output cannot inject markup.
- An always-visible context line that says whether the chat is "below threshold" or "compressing".
- A **Summarize context** button and a **Memory** page showing the summary and the whole
  conversation, with a progress bar while a summary runs.

**A bug story worth telling (shows you understand the stack).** Timestamps were wrong by 5.5 hours.
The API sends UTC times without a `Z`, and the browser read them as local time. Fix: one helper
(`parseTs`) treats them as UTC, and a `Time` component shows "5m ago" with the exact local time on
hover. Alerts now also show "last fired" and "created".

**Newest first.** Runs, logs, alerts, audit, events and metrics all sort by timestamp, newest
first.

**Delete agent.** A Delete button with a confirmation. Agents with history cannot be erased
(history is append-only), so the UI offers **Archive** instead, which hides the agent and deletes
its chats while keeping its run history.

### Demo script (about 4 minutes)
1. Start: `docker compose up -d --build`, open http://localhost:8080, log in as the demo user.
2. **Dashboard**: totals, runs per hour, recent logs.
3. **Alerts**: show a rule, its "last fired" time, open History.
4. **Agent Chat**: new chat, ask something short, show the progress bar and the "Below threshold"
   line. Ask a few more questions until it flips to "Compressing", then open **Memory** to show the
   summary and "updating…" badge.
5. **Agents**: show the Delete/Archive behaviour.
6. Mention the Themes page last.

### Likely questions
- **How does the frontend know who you are?** JWT stored in `localStorage`, sent on every request.
- **Why no CORS issues?** The browser only talks to one origin; nginx proxies `/api` to the backend.
- **How do you avoid stale data?** `useApi` reloads on demand; the chat and memory pages poll a status
  endpoint while a background summary is running.

### Files to open
`frontend/src/pages/Chat.tsx`, `frontend/src/components/Markdown.tsx`,
`frontend/src/components/ui.tsx` (`parseTs`, `ago`, `Time`), `HOW_TO_RUN.md`.

---

## 5. Krishna: backend and database

### What you own
The FastAPI service, authentication, the data model, and the MySQL features that make this more
than a CRUD app.

### Talking points

**Layers.** `app/api/*.py` (routers) -> Pydantic `schemas` (validation) -> SQLAlchemy `models` ->
MySQL. Config comes from environment variables via `pydantic-settings`. `SECRET_KEY` is required;
the app refuses to start without it.

**Auth.** Passwords hashed with **bcrypt**; login returns a **JWT** (HS256, 60 minutes). Every
protected route uses the `get_current_user` dependency. Ownership is checked on every resource: you
only ever see your own agents, runs, chats, alerts.

**The database does real work (the 12 "novelties").** Say a few clearly:
1. **Tamper-evident audit chain**: a trigger links each audit row to the previous one with SHA-256;
   a stored procedure verifies the chain.
2. **Append-only history**: triggers reject UPDATE/DELETE on events, logs and metrics, and DELETE on
   runs. History cannot be quietly edited, even by a buggy API.
3. **In-database alert engine**: inserting a metric fires a trigger that evaluates the alert rules.
4. **Sliding-window failure rules** ("5 failures in 10 minutes"), also in triggers.
5. **Latency anomaly detection** using window functions over the previous 20 runs.
6. **Cost attribution**, **trace trees** (parent/child runs with recursive CTEs), **error
   signatures**, **monthly partitioning with retention**, **hourly rollups** via a scheduled
   `EVENT`, **database-enforced row isolation**, and **EXPLAIN-verified queries**.

Full table with file names and tests: `docs/novelties.md`.

**Design decisions with a reason.**
- Partitioned tables cannot have foreign keys in MySQL, so `logs` and `events` use `BEFORE INSERT`
  triggers to validate their run.
- Deleting rows is forbidden, so retention drops whole partitions (the one sanctioned removal).
- User identity is carried inside the database per transaction (`@app_user_id`), cleared when a
  pooled connection is reused, so database views can enforce row isolation.

**What we added for chat.**
- `conversations` table; messages (`agent_memory`) now belong to a conversation, with a cascade on
  delete. Old per-agent history was migrated automatically into one "Previous conversation" per
  agent at startup.
- Endpoints: list/create/rename/delete conversations, send a message, list messages, **context
  status**, read summary, and start a summary (returns `202` immediately).
- **Soft delete for agents** (`deleted_at`): hard delete when nothing depends on the agent,
  otherwise a 409, and an explicit `archive=true` option that hides the agent and removes its chats
  while keeping the append-only history.
- Consistent **newest-first ordering** with an `id` tiebreaker so pagination is stable.

### Likely questions
- **Why triggers instead of application code?** They protect the data from every client, not only
  our API (scripts, DBAs, future services).
- **How is the audit chain verified?** `sp_verify_audit_chain` recomputes each hash and reports the
  first break.
- **Why can't you delete an agent that has runs?** Runs are append-only; the foreign key and
  trigger block it. That is intended, hence archive.
- **How do you prevent users seeing each other's data?** Ownership checks in every router, plus
  database views keyed by the per-transaction user id.
- **How are tests run?** `pytest` against a real MySQL test database that is rebuilt from the same
  SQL files production uses (154 tests).

### Files to open
`backend/app/main.py`, `backend/app/api/agents.py`, `backend/app/api/chat.py`,
`backend/app/models/`, `database/schema.sql`, `database/migrations/`, `docs/novelties.md`.

---

## 6. Akshay: context compression strategy and nginx

### What you own
The strategy that keeps long conversations affordable, how summaries run without blocking the user,
and the nginx reverse proxy.

### 6.1 The problem
A model has no memory: every request must include the whole conversation. Long chats get slow and
expensive, and eventually hit the model's limit. We reduce the context we send **without deleting
anything**: every message always stays in MySQL.

### 6.2 The strategy in one picture: a hybrid, not a single trick

For each new message the builder (`backend/app/services/context.py`) fills a **6,000-token budget**
in this order:

| Layer | What goes in | How | Cap |
|---|---|---|---|
| **Recent window** | Last 6 messages not yet summarized | Sent word for word | 50% of budget |
| **Pinned opening** | The first exchange of the chat (usually states the goal) | Lightly shortened | 8% |
| **Recall** | Older exchanges that match the new message | BM25 keyword scoring, **original wording** | 30%, max 4 exchanges, only matches scoring at least half of the best one |
| **Shortened history** | Remaining older exchanges | Rule-based shortening | 25% |
| **Summary** | The oldest part of the chat | Written by the model, **appended** | Counts against budget |

Messages already covered by a summary are **not** sent again word for word (the summary stands in
for them), but recall can still bring an old exchange back in full if the new message is about it.

### 6.3 Rule-based shortening (no model call, cannot fail)
- Code blocks become `[code omitted]`; whitespace is collapsed.
- Leading and trailing filler is removed ("Sure!", "Let me know if...").
- Old **assistant** replies are cut to their first 2 sentences (max 320 characters); old **user**
  messages keep up to 500 characters, because the question carries the intent.
- Low-information words are dropped: articles, be-verbs, intensifiers ("very", "really", "just").
  "was thinking" keeps its "was" (tense). **Negations, numbers, names, code and prepositions are
  never dropped**, because removing "not" would flip the meaning.

### 6.4 Recall (BM25)
We score each older exchange against the **new message only** (the previous turn is already in the
recent window, and borrowing its words recalled unrelated topics in our tests). Only strong matches
are kept, so a question like "what is 2+2" recalls nothing.

### 6.5 Summaries: how they work (be precise here)
- **Past the threshold, it appends. It does not rebuild from the previous summary.**
  1. Take messages not yet covered, minus the latest 3 (kept verbatim).
  2. Split into chunks of at most 5,000 characters.
  3. The model sees **only that chunk** (never the existing summary) and returns `- topic: answer`
     bullets.
  4. The bullets are added to the end of the existing summary, and `summarized_through_id`
     advances.
  5. Only if the whole summary exceeds 5,000 characters does a second pass rewrite the entire
     summary more tersely, keeping every topic. If it is still too long, we keep the old summary.
- **Rebuild** clears the summary and redoes it from all raw messages.
- **Why append?** Each call is small, and old detail does not erode through repeated rewriting. The
  cost: if a topic comes up twice you can get two bullets, merged only at the cap or on Rebuild.

### 6.6 When summaries run, and without blocking the user
- **Automatic:** after a reply, if the chat now has more than 6 unsummarized messages or more than
  about 3,000 tokens, a **background job** starts. The user is not kept waiting, and the next
  message is smaller.
- **Manual:** the Summarize button (Chat) or Rebuild button (Memory) starts the same job and returns
  `202 Accepted` in milliseconds. The UI polls `GET /conversations/{id}/context` and shows a
  progress bar.
- **One job per chat:** the backend refuses a second summary while one is running (the buttons are
  disabled and the Memory page explains why). A failed automatic job waits 5 minutes before
  retrying.
- **Failure is harmless:** if the model fails (for example a free-model rate limit), messages are
  untouched, the real reason is shown, and chat keeps working.

### 6.7 Making it visible
Every reply returns how much context was used. The UI shows, for example,
"~1,308 of ~3,374 tokens sent (61% saved), 6 recent, 2 recalled, 18 shortened". The status line has
three states: **empty**, **below threshold** (the whole chat is sent as is, no summary needed), and
**compressing**.

**Measured results (be ready to quote, and say they are estimates):**
- Simulation, 24 exchanges: a foreign-key question sent about 1,308 of 3,374 tokens (61% saved);
  an unrelated question about 1,188 (65% saved).
- Real run, 4 messages summarized: 1,487 characters became 332 (78% smaller).

### 6.8 nginx
**Role.** The `frontend` container is nginx. It does two jobs:
1. Serves the built React app, with a **single-page-app fallback** (`try_files ... /index.html`) so
   a refresh on `/chat` works.
2. **Reverse-proxies** `/api/`, `/health`, `/docs` and `/openapi.json` to `backend:8000`.

**Why it matters.**
- **Same origin:** the browser only talks to port 8080, so there are no CORS problems in
  production.
- **Smaller attack surface:** only nginx is published; the backend and MySQL are reachable only
  inside the Docker network.
- **The timeout story (great to tell):** the Summarize button failed with a **504 Gateway Timeout**.
  Cause: the model call took longer than nginx's default 60-second `proxy_read_timeout`. We fixed it
  twice over: summaries now run in the **background** and return at once, and nginx's
  `proxy_read_timeout` and `proxy_send_timeout` are **300 s** so slow models can still finish normal
  chat replies.

**Compose topology.** `db` (MySQL 8 with `--log-bin-trust-function-creators=1` and
`--event-scheduler=ON`, health-checked), `backend` (waits for a healthy db, builds the schema and
demo data on first start, then runs uvicorn), `frontend` (nginx, the only published port).

### Likely questions
- **Why not just keep the last N messages?** Fast, but the model forgets earlier facts. Recall and
  summaries keep them reachable.
- **Why not summarize everything with a model?** That costs an extra call every time, can fail, and
  was lossy. Rules are free and deterministic; the model summary is the last resort.
- **How do you stop a summary being written twice?** One running job per chat, enforced by the
  backend, shown in the UI.
- **Is the token count exact?** No: about 4 characters per token, used for budgeting and display.
- **Why nginx and not serve React from FastAPI?** Separation of concerns, efficient static file
  serving, one place for timeouts and routing.

### Files to open
`backend/app/services/context.py` (`build_context`, `shorten`, `bm25_scores`),
`backend/app/api/chat.py` (`_refresh_summary`, `_run_summary_job`, `get_conversation_context_status`),
`frontend/nginx.conf`, `docker-compose.yml`.

---

## 7. Honest limits (say these before someone else does)

- **Recall is keyword-based**, not semantic. "That thing we discussed" will not find an old topic
  with different wording. Embeddings are the upgrade.
- **Token counts are estimates** (characters / 4), not tokenizer-exact.
- **Summaries append**, so a revisited topic can appear twice until the cap or a Rebuild.
- **The agent's own model writes the summary**, so a slow or free model makes summaries slow or
  rate-limited. Failures are shown and harmless.
- **Background job state is in memory.** If the backend restarts mid-summary the job is lost; nothing
  is corrupted and it can be started again. It also assumes a single backend worker.
- **If older history still does not fit even after shortening**, the chat endpoint summarizes the
  overflow inline once, best effort. A very slow model could make that one reply slow.
- **No streaming** of model replies.
- **Cost is `unpriced`** until prices are entered in `model_pricing`.
- **Demo seed data is dated** (late October), so it shows as "35d ago". That is the real age of the
  seed, not a bug.
- The audit chain proves stored rows were not altered; it cannot prove every action was recorded.

---

## 8. Cross-questions: who answers what

| If they ask... | Answer | Hand off to |
|---|---|---|
| "How does the chat get its context?" | The hybrid pipeline in 6.2 | Akshay |
| "What does the model actually receive?" | System message with background + recent messages + your message | Pranav |
| "Why can't I delete this agent?" | Append-only history; archive instead | Krishna |
| "Why did the page show times wrong?" | UTC without a zone suffix, fixed in the frontend | Himanshu |
| "How do you run it?" | `docker compose up -d --build`, see `HOW_TO_RUN.md` | Himanshu |
| "How is it secured?" | bcrypt + JWT, ownership checks, DB row isolation, only 8080 exposed | Krishna / Akshay |
| "What if the AI provider is down?" | Run marked failed, error shown, input kept, history intact | Pranav |
| "What would you improve?" | Embeddings, streaming, merging duplicate summary bullets, durable job queue | Everyone |

### Last-minute checklist
- [ ] Docker Desktop engine is running (`docker info` works).
- [ ] `.env` has a **valid** `OPENROUTER_API_KEY`, then `docker compose up -d`.
- [ ] http://localhost:8080/health says `"database":"connected"`.
- [ ] You can log in, open Agent Chat, and get one real reply.
- [ ] Agent model names are valid OpenRouter ids (for example `openai/gpt-4o`).
- [ ] Each person can explain the **one chat message end to end** (section 1) in under a minute.
