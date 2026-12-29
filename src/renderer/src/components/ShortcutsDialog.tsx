import Modal from './Modal'
import { setState } from '../state/store'

const ROWS: [string, string][] = [
  ['← / →', 'Previous / next move'],
  ['Home / End', 'Start of the game / end of the line'],
  ['F', 'Flip the board'],
  ['1 / 2 / 3', 'Analysis / Review / Coach tab'],
  ['Ctrl+O', 'Load a PGN or FEN'],
  ['Ctrl+L', 'Open the library'],
  ['Ctrl+I', 'Import games from Chess.com or Lichess'],
  ['Ctrl+S', 'Save the game to the library'],
  ['Ctrl+,', 'Settings'],
  ['?', 'This list'],
  ['Esc', 'Close a dialog'],
  ['Enter / Shift+Enter', 'In the coach chat: send / new line']
]

export default function ShortcutsDialog(): React.JSX.Element {
  return (
    <Modal
      title="Keyboard shortcuts"
      onClose={() => setState({ modal: null })}
      testId="shortcuts-dialog"
    >
      <table className="summary">
        <tbody>
          {ROWS.map(([k, d]) => (
            <tr key={k}>
              <th>
                <kbd>{k}</kbd>
              </th>
              <td>{d}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  )
}
