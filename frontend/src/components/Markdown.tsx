import { useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const text = String((children as { props?: { children?: unknown } })?.props?.children ?? '').replace(/\n$/, '')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard unavailable */ }
  }
  return (
    <div className="md-code">
      <button type="button" className="md-copy" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      <pre>{children}</pre>
    </div>
  )
}

/** Renders model output as Markdown. Raw HTML is not interpreted (react-markdown escapes it). */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer nofollow" />,
          pre: ({ node: _node, children: kids }) => <CodeBlock>{kids}</CodeBlock>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  )
}
