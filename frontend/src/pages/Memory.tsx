import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { AgentSummary, ContextStatus, Conversation, ConversationMessages, MemorySummary, MemoryTurn, SummaryJob } from '../api/types'
import { useApi } from '../api/useApi'
import { Markdown } from '../components/Markdown'
import { Card, PageHeader } from '../components/ui'

export default function Memory() {
  const agents = useApi(() => api<AgentSummary[]>('/agents', { query: { limit: 100 } }), [])
  const [agentId, setAgentId] = useState(0)
  const [chats, setChats] = useState<Conversation[]>([])
  const [chatId, setChatId] = useState(0)
  const [status, setStatus] = useState<ContextStatus | null>(null)
  const [summary, setSummary] = useState<MemorySummary | null>(null)
  const [messages, setMessages] = useState<MemoryTurn[]>([])
  const [loading, setLoading] = useState(false)
  const [starting, setStarting] = useState(false)
  const [tick, setTick] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!agentId && agents.data?.length) setAgentId(agents.data[0].id)
  }, [agentId, agents.data])

  useEffect(() => {
    setChatId(0)
    if (!agentId) { setChats([]); return }
    let cancelled = false
    api<Conversation[]>('/conversations', { query: { agent_id: agentId } })
      .then((list) => { if (!cancelled) { setChats(list); setChatId(list[0]?.id ?? 0) } })
      .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load chats.') })
    return () => { cancelled = true }
  }, [agentId])

  useEffect(() => {
    if (!chatId) { setSummary(null); setMessages([]); return }
    let cancelled = false
    setLoading(true); setError('')
    Promise.all([
      api<MemorySummary>(`/conversations/${chatId}/memory/summary`),
      api<ConversationMessages>(`/conversations/${chatId}/messages`),
      api<ContextStatus>(`/conversations/${chatId}/context`),
    ]).then(([compressed, raw, ctx]) => {
      if (cancelled) return
      setStatus(ctx)
      setSummary(compressed)
      setMessages(raw.messages)
    }).catch((e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load agent memory.')
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [chatId, tick])

  // Keep this page in step with the chat. Poll fast while a summary runs and slower otherwise, so a summary
  // started automatically from the Chat page (or another tab), new messages, and finished jobs all show up
  // here without a manual refresh.
  const statusRef = useRef<ContextStatus | null>(null)
  statusRef.current = status
  const wasSummarizing = useRef(false)
  useEffect(() => { if (status?.summarizing) wasSummarizing.current = true }, [status?.summarizing])
  useEffect(() => {
    if (!chatId) return
    const sig = (c: ContextStatus | null) => c ? [c.summarizing, c.message_count, c.summarized_messages, c.summary_tokens, c.state, c.summary_error].join('|') : ''
    const timer = setInterval(async () => {
      try {
        const latest = await api<ContextStatus>(`/conversations/${chatId}/context`)
        if (sig(latest) === sig(statusRef.current)) return
        if (latest.summarizing) wasSummarizing.current = true
        setStatus(latest)
        if (!latest.summarizing) {
          if (wasSummarizing.current) {
            wasSummarizing.current = false
            if (latest.summary_error) setError(`Summarizing failed: ${latest.summary_error}`)
            else setNotice('Summary finished. It now replaces those messages in the context sent to the model.')
          }
          setTick((t) => t + 1) // reload the summary and the message list
        }
      } catch { /* keep polling */ }
    }, status?.summarizing ? 1500 : 3000)
    return () => clearInterval(timer)
  }, [chatId, status?.summarizing])

  const compact = async () => {
    if (!chatId) return
    setStarting(true); setError(''); setNotice('')
    try {
      const job = await api<SummaryJob>(`/conversations/${chatId}/memory/summary?rebuild=true`, { method: 'POST' })
      if (!job.started) setNotice(job.message)
      setStatus(await api<ContextStatus>(`/conversations/${chatId}/context`))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the summary.')
    } finally { setStarting(false) }
  }
  const busy = starting || !!status?.summarizing

  const selected = agents.data?.find((agent) => agent.id === agentId)
  const coveredMessages = messages.filter((message) => message.id <= (summary?.summarized_through_id ?? 0))
  const uncoveredMessages = messages.filter((message) => message.id > (summary?.summarized_through_id ?? 0))
  const hasUncompressedMessages = messages.some((message) => message.id > (summary?.summarized_through_id ?? 0))
  return <>
    <PageHeader title="Memory" sub="The compact summary sent to the model, with the source turns it represents.">
      {selected && chatId > 0 && <button className="btn" onClick={compact} disabled={loading || busy || messages.length === 0}>
        {busy ? 'Rebuilding…' : 'Rebuild summary from all messages'}
      </button>}
      <select value={agentId} onChange={(e) => setAgentId(Number(e.target.value))} aria-label="Choose agent">
        {(agents.data ?? []).map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · {agent.model}</option>)}
      </select>
      <select value={chatId} onChange={(e) => setChatId(Number(e.target.value))} aria-label="Choose chat" disabled={!chats.length}>
        {!chats.length && <option value={0}>No chats</option>}
        {chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
      </select>
    </PageHeader>
    {error && <div className="err" role="alert">⚠ {error}</div>}
    {busy && <div role="status"><div className="progress" aria-hidden="true" /><p className="mono">{status?.summary_trigger === 'auto'
            ? 'An automatic summary is already running for this chat (started because it went past the threshold). Rebuild is disabled until it finishes, so the same messages are never summarized twice.'
            : 'A summary you requested is running in the background.'} Large or free models can take a minute or two. This page updates when it finishes.</p></div>}
    {notice && <p className="mono" role="status">{notice}</p>}
    {!agents.loading && !agents.data?.length && <p className="mono">Register an agent and chat with it to build persistent memory.</p>}
    {selected && <>
      <div className="grid g4" style={{ marginBottom: 20 }}>
        <Card><div className="mono">MESSAGES SUMMARIZED</div><h2>{summary?.source_message_count ?? 0}</h2></Card>
        <Card><div className="mono">CHARACTERS SUMMARIZED</div><h2>{(summary?.source_chars ?? 0).toLocaleString()}</h2></Card>
        <Card><div className="mono">SUMMARY CHARACTERS</div><h2>{(summary?.summary_chars ?? 0).toLocaleString()}</h2></Card>
        <Card><div className="mono">SUMMARY REDUCTION</div><h2>{summary?.reduction_pct ?? 0}%</h2></Card>
      </div>
      {status && <Card>
        <h3>{status.state === 'verbatim' ? 'Below the context threshold' : status.state === 'compressing' ? 'Context is being compressed' : 'Context status'}</h3>
        <p className="mono" role="status">{status.message}</p>
        <p className="mono" style={{ margin: 0 }}>
          {status.message_count} messages · ~{status.total_tokens.toLocaleString()} tokens in total · threshold {status.recent_limit_messages} messages / ~{status.recent_limit_tokens.toLocaleString()} tokens
        </p>
      </Card>}
      <Card style={{ marginTop: 20 }}>
        <h3>Summary sent to the model{status?.summarizing && <span className="badge" style={{ marginLeft: 10 }}>updating…</span>}</h3>
        {loading ? <p className="mono">Loading memory…</p> : summary?.summary
          ? <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit', margin: 0 }}>{summary.summary}</pre>
          : <p className="mono">No summary exists for this chat. {status?.state === 'verbatim' ? 'It is not needed yet: the whole conversation below is sent as it is.' : 'Use “Rebuild summary from all messages” to create one.'}</p>}
      </Card>
      <Card style={{ marginTop: 20 }}>
        <h3>{uncoveredMessages.length === messages.length ? 'Whole conversation (sent as it is)' : 'Messages sent as they are (not covered by the summary)'}</h3>
        <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
          {uncoveredMessages.map((turn) => <div key={turn.id} style={{ padding: 12, border: '2px solid var(--ink)', background: turn.role === 'user' ? 'var(--surface)' : 'var(--a1)', color: turn.role === 'user' ? undefined : '#111' }}>
            <strong>{turn.role === 'user' ? 'User' : selected.name} · run #{turn.run_id}</strong>
            <div style={{ marginTop: 6 }}>{turn.role === 'assistant' ? <Markdown>{turn.content}</Markdown> : <span style={{ whiteSpace: 'pre-wrap' }}>{turn.content}</span>}</div>
          </div>)}
          {!loading && !uncoveredMessages.length && <p className="mono">Every message is covered by the summary above.</p>}
        </div>
      </Card>
      {coveredMessages.length > 0 && <Card style={{ marginTop: 20 }}>
        <details>
          <summary style={{ cursor: 'pointer', fontWeight: 800 }}>Show the {coveredMessages.length} original messages represented by this summary</summary>
          <div style={{ display: 'grid', gap: 12, marginTop: 16 }}>
            {coveredMessages.map((turn) => <div key={turn.id} style={{ padding: 12, border: '2px solid var(--ink)', background: turn.role === 'user' ? 'var(--surface)' : 'var(--a1)', whiteSpace: 'pre-wrap' }}>
              <strong>{turn.role === 'user' ? 'User' : selected.name} · run #{turn.run_id}</strong>
              <div style={{ marginTop: 6 }}>{turn.content}</div>
            </div>)}
            {!coveredMessages.length && <p className="mono">No source turns are covered by a summary yet.</p>}
          </div>
        </details>
      </Card>}
    </>}
  </>
}
