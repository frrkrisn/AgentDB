import { FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { AgentSummary, ChatResult, Conversation, ContextStatus, ConversationMessages, MemoryTurn, SummaryJob } from '../api/types'
import { useApi } from '../api/useApi'
import { Markdown } from '../components/Markdown'
import { Card, PageHeader, Time } from '../components/ui'

const STAGES = [
  { after: 0, text: 'Sending your message…' },
  { after: 2, text: 'Waiting for the model to respond…' },
  { after: 8, text: 'Still thinking — longer answers take a little while…' },
  { after: 20, text: 'Almost there. Older context may be getting summarized…' },
]

export default function Chat() {
  const agents = useApi(() => api<AgentSummary[]>('/agents', { query: { limit: 100 } }), [])
  const [agentId, setAgentId] = useState(0)
  const [chats, setChats] = useState<Conversation[]>([])
  const [chatsLoading, setChatsLoading] = useState(false)
  const [activeId, setActiveId] = useState(0)
  const [history, setHistory] = useState<MemoryTurn[]>([])
  const [threadLoading, setThreadLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState<{ chatId: number; text: string } | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [starting, setStarting] = useState(false)
  const wasSummarizing = useRef(false)
  const [status, setStatus] = useState<ContextStatus | null>(null)
  const [error, setError] = useState('')
  const [contextInfo, setContextInfo] = useState('')
  const threadEnd = useRef<HTMLDivElement>(null)
  const activeRef = useRef(0)
  activeRef.current = activeId

  useEffect(() => {
    if (!agentId && agents.data?.length) setAgentId(agents.data[0].id)
  }, [agentId, agents.data])

  const loadChats = useCallback(async (selectId?: number) => {
    if (!agentId) { setChats([]); setActiveId(0); return }
    setChatsLoading(true)
    try {
      const list = await api<Conversation[]>('/conversations', { query: { agent_id: agentId } })
      setChats(list)
      setActiveId((current) => selectId ?? (list.some((c) => c.id === current) ? current : (list[0]?.id ?? 0)))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load chats.')
    } finally { setChatsLoading(false) }
  }, [agentId])

  useEffect(() => { setActiveId(0); setHistory([]); setContextInfo(''); void loadChats() }, [loadChats])

  useEffect(() => {
    if (!activeId) { setHistory([]); return }
    let cancelled = false
    setThreadLoading(true)
    api<ConversationMessages>(`/conversations/${activeId}/messages`)
      .then((result) => { if (!cancelled) setHistory(result.messages) })
      .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load messages.') })
      .finally(() => { if (!cancelled) setThreadLoading(false) })
    return () => { cancelled = true }
  }, [activeId])

  // Always-visible explanation of how this chat's history is sent (and whether it needs summarizing).
  useEffect(() => {
    if (!activeId) { setStatus(null); return }
    let cancelled = false
    api<ContextStatus>(`/conversations/${activeId}/context`)
      .then((result) => { if (!cancelled) setStatus(result) })
      .catch(() => { if (!cancelled) setStatus(null) })
    return () => { cancelled = true }
  }, [activeId, history, starting])

  // While a summary is generating (started here or automatically after a chat), poll until it ends.
  useEffect(() => {
    if (!activeId || !status?.summarizing) return
    wasSummarizing.current = true
    const timer = setInterval(async () => {
      try { setStatus(await api<ContextStatus>(`/conversations/${activeId}/context`)) } catch { /* keep polling */ }
    }, 2000)
    return () => clearInterval(timer)
  }, [activeId, status?.summarizing])

  useEffect(() => {
    if (!status || status.summarizing || !wasSummarizing.current) return
    wasSummarizing.current = false
    if (status.summary_error) setError(`Summarizing failed: ${status.summary_error}`)
    else setContextInfo('Summary finished. It now replaces the older messages in the context sent to the model.')
  }, [status])

  useEffect(() => {
    if (!pending) { setElapsed(0); return }
    const started = Date.now()
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500)
    return () => clearInterval(timer)
  }, [pending])

  useEffect(() => { threadEnd.current?.scrollIntoView({ block: 'end' }) }, [history, pending])

  const newChat = async () => {
    if (!agentId) return
    setError('')
    try {
      const created = await api<Conversation>('/conversations', { method: 'POST', json: { agent_id: agentId } })
      setChats((list) => [created, ...list])
      setActiveId(created.id); setHistory([]); setContextInfo('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create a chat.') }
  }

  const rename = async (chat: Conversation) => {
    const title = window.prompt('Rename chat', chat.title)?.trim()
    if (!title || title === chat.title) return
    try {
      const updated = await api<Conversation>(`/conversations/${chat.id}`, { method: 'PATCH', json: { title } })
      setChats((list) => list.map((c) => (c.id === chat.id ? updated : c)))
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not rename the chat.') }
  }

  const remove = async (chat: Conversation) => {
    if (!window.confirm(`Delete "${chat.title}" and its messages? This cannot be undone.`)) return
    try {
      await api(`/conversations/${chat.id}`, { method: 'DELETE' })
      if (activeId === chat.id) { setActiveId(0); setHistory([]) }
      await loadChats()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not delete the chat.') }
  }

  const send = async (event?: FormEvent) => {
    event?.preventDefault()
    const text = message.trim()
    if (!agentId || !text || pending) return
    setError('')
    let chatId = activeId
    try {
      if (!chatId) {
        const created = await api<Conversation>('/conversations', { method: 'POST', json: { agent_id: agentId } })
        chatId = created.id
        setChats((list) => [created, ...list]); setActiveId(chatId)
      }
      setMessage(''); setPending({ chatId, text })
      const result = await api<ChatResult>(`/conversations/${chatId}/chat`, { method: 'POST', json: { message: text } })
      if (activeRef.current === chatId) {
        const saved = await api<ConversationMessages>(`/conversations/${chatId}/messages`)
        setHistory(saved.messages)
        const sent = result.context_sent_tokens.toLocaleString()
        const full = result.context_original_tokens.toLocaleString()
        if (result.context_original_tokens === result.context_sent_tokens && !result.recalled_exchanges && !result.condensed_exchanges) {
          setContextInfo(result.recent_messages === 0
            ? 'Context: this was the first message in the chat, so there was no earlier history to send or compress.'
            : `Context: the whole history (~${full} tokens) was sent as is. Compression starts once older messages fall out of the recent window.`)
        } else {
          const extras = [`${result.recent_messages} recent messages`, result.pinned ? 'opening kept' : '', result.recalled_exchanges ? `${result.recalled_exchanges} recalled` : '', result.condensed_exchanges ? `${result.condensed_exchanges} shortened` : '', result.dropped_exchanges ? `${result.dropped_exchanges} left out` : '', result.summary_used ? 'summary' : ''].filter(Boolean).join(' · ')
          setContextInfo(`Context: ~${sent} of ~${full} tokens sent (${result.context_reduction_pct}% saved) — ${extras}. Estimates, not exact token counts.`)
        }
      }
      await loadChats(activeRef.current || chatId)
    } catch (e) {
      setMessage(text)
      setError(e instanceof Error ? e.message : 'The model request failed.')
    } finally { setPending(null) }
  }

  const summarize = async () => {
    if (!activeId || starting || status?.summarizing || pending) return
    if (status?.state === 'verbatim' && !window.confirm('This chat has not crossed the context threshold, so it does not need summarizing yet. Summarize anyway?')) return
    setError(''); setStarting(true)
    try {
      const job = await api<SummaryJob>(`/conversations/${activeId}/memory/summary`, { method: 'POST' })
      if (!job.started) setContextInfo(job.message)
      setStatus(await api<ContextStatus>(`/conversations/${activeId}/context`))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the summary.')
    } finally { setStarting(false) }
  }
  const summarizing = starting || !!status?.summarizing

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
  }

  const selected = agents.data?.find((agent) => agent.id === agentId)
  const showPending = pending && pending.chatId === activeId
  const stage = [...STAGES].reverse().find((s) => elapsed >= s.after)?.text
  return <>
    <PageHeader title="Agent Chat" sub="Start separate chats with the same model. Each chat keeps its own history and context.">
      <select value={agentId} onChange={(e) => setAgentId(Number(e.target.value))} aria-label="Choose agent" disabled={!!pending}>
        {(agents.data ?? []).map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · {agent.model}</option>)}
      </select>
    </PageHeader>
    {error && <div className="err" role="alert">⚠ {error}</div>}
    {!agents.loading && !agents.data?.length && <p className="mono">Register an agent first. Its model field should be an OpenRouter model ID, such as openai/gpt-4o-mini.</p>}
    {selected && <div className="chat-shell">
      <Card>
        <button className="btn" style={{ width: '100%', marginBottom: 12 }} onClick={newChat} disabled={!!pending}>+ New chat</button>
        <div className="chat-list" aria-label="Chats">
          {chatsLoading && !chats.length && <p className="mono">Loading chats…</p>}
          {!chatsLoading && !chats.length && <p className="mono">No chats yet. Start one below.</p>}
          {chats.map((chat) => <div key={chat.id}>
            <button className={`chat-item${chat.id === activeId ? ' active' : ''}`} style={{ width: '100%' }} onClick={() => setActiveId(chat.id)} disabled={!!pending && chat.id !== activeId}>
              <span className="t">{chat.title}</span>
              <span className="m">{chat.message_count} messages · <Time iso={chat.updated_at} /></span>
            </button>
            {chat.id === activeId && <div className="row" style={{ marginTop: 6, gap: 8 }}>
              <button className="btn ghost" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => rename(chat)} disabled={!!pending}>Rename</button>
              <button className="btn ghost" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => remove(chat)} disabled={!!pending}>Delete</button>
            </div>}
          </div>)}
        </div>
      </Card>

      <Card>
        <div className="chat-thread" aria-live="polite">
          {threadLoading && <p className="mono">Loading messages…</p>}
          {!threadLoading && !history.length && !showPending && <p className="mono">{activeId ? 'This chat is empty. Send a message to begin.' : 'Type a message to start a new chat.'}</p>}
          {history.map((turn) => <div key={turn.id} className={`bubble ${turn.role}`}>
            <div className="who">{turn.role === 'user' ? 'You' : selected.name}<span><Time iso={turn.created_at} /></span></div>
            <div style={{ marginTop: 6 }}>{turn.role === 'assistant' ? <Markdown>{turn.content}</Markdown> : <span style={{ whiteSpace: 'pre-wrap' }}>{turn.content}</span>}</div>
          </div>)}
          {showPending && <>
            <div className="bubble user"><div className="who">You</div><div style={{ marginTop: 6 }}>{pending.text}</div></div>
            <div className="bubble assistant" role="status">
              <div className="who">{selected.name}<span>{elapsed}s</span></div>
              <div className="progress" style={{ marginTop: 8 }} aria-hidden="true" />
              <div style={{ marginTop: 8 }}>{stage}</div>
            </div>
          </>}
          <div ref={threadEnd} />
        </div>
        {summarizing && <div role="status"><div className="progress" aria-hidden="true" /><p className="mono">Summarizing this chat with {selected.model} in the background{status?.summary_trigger === 'auto' ? ' (automatic, past the threshold)' : ''}. You can keep chatting; this can take a minute or two.</p></div>}
        {status && <p className="mono" role="status" style={{ borderLeft: '4px solid var(--ink)', paddingLeft: 10 }}>
          <strong>{status.state === 'verbatim' ? 'Below threshold · ' : status.state === 'compressing' ? 'Compressing · ' : ''}</strong>{status.message}
        </p>}
        {contextInfo && <p className="mono">{contextInfo}</p>}
        {activeId > 0 && <div className="row" style={{ marginBottom: 12 }}>
          <button type="button" className="btn alt2" onClick={summarize} disabled={!!pending || summarizing || history.length === 0} title="Condense this chat's messages into a summary that replaces them in future context">
            {summarizing ? 'Summarizing…' : 'Summarize context'}
          </button>
        </div>}
        <form onSubmit={send}>
          <label htmlFor="agent-message">Message</label>
          <textarea id="agent-message" value={message} onChange={(e) => setMessage(e.target.value)} onKeyDown={onKey} maxLength={12000} rows={3} placeholder="Ask your agent… (Enter to send, Shift+Enter for a new line)" disabled={!!pending} />
          <button className="btn" disabled={!!pending || !message.trim()} style={{ marginTop: 12 }}>{pending ? 'Waiting for model…' : 'Send'}</button>
        </form>
      </Card>
    </div>}
  </>
}
