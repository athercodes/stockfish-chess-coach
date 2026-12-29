// The Claude Code extras, under Advanced and only when Claude Code is the chosen AI.
import { useEffect, useState } from 'react'
import type { InitSummary, Settings } from '@shared/types'

export default function ClaudeCodeSettings(props: {
  draft: Settings
  onCoach: (v: Partial<Settings['coach']>) => void
}): React.JSX.Element {
  const { draft, onCoach } = props
  const [init, setInit] = useState<InitSummary | null>(null)

  useEffect(() => {
    window.api
      .invoke('coach:status')
      .then((c) => setInit(c.init ?? null))
      .catch(() => setInit(null))
  }, [])

  return (
    <fieldset data-testid="claude-code-settings">
      <legend>Claude Code</legend>
      <label>
        Model
        <input
          value={draft.coach.claudeCodeModel}
          onChange={(e) => onCoach({ claudeCodeModel: e.target.value })}
        />
      </label>
      <label>
        <span>
          Path to <code>claude</code> (optional)
        </span>
        <input
          value={draft.coach.claudePath}
          placeholder="found automatically"
          onChange={(e) => onCoach({ claudePath: e.target.value })}
        />
      </label>
      <details className="loads" data-testid="what-loads">
        <summary>What still loads in coach chats</summary>
        {init ? (
          <InitView init={init} />
        ) : (
          <p className="muted small">Shown after the first coach answer.</p>
        )}
      </details>
    </fieldset>
  )
}

function InitView({ init }: { init: InitSummary }): React.JSX.Element {
  const row = (label: string, items: string[]): React.JSX.Element => (
    <li>
      <b>{label}:</b> {items.length ? items.join(', ') : 'none'}
    </li>
  )
  return (
    <div className="small">
      <p className="muted">
        Reported by Claude Code at the start of the last coach answer (
        {init.at.slice(0, 19).replace('T', ' ')}). The coach may use only the chess tools: if
        anything else is listed here, the app stops the chat.
      </p>
      <ul>
        {row('Tools', init.tools)}
        {row(
          'MCP servers',
          init.mcpServers.map((s) => `${s.name} (${s.status})`)
        )}
        {row('Plugins', init.plugins)}
        {row('Agents', init.agents)}
        {row('Skills', init.skills)}
        {row('Slash commands', init.slashCommands)}
      </ul>
    </div>
  )
}
