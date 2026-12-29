# Chess Coach: Stockfish game review for Windows

A free, open-source desktop app for analysing chess games you have already played. Stockfish does the
analysis, and an AI coach can explain the moves in plain words if you want one.

![Chess Coach reviewing a game: board, move list, evaluation graph and a blunder explained](docs/images/review.png)

_The players and game are invented, and the AI text in the picture is sample text._

## What it does

- Imports your games from **Chess.com** or **Lichess**, or takes a pasted **PGN** or FEN
- Reviews a whole game with **Stockfish**: a label for every move (best, inaccuracy, mistake, blunder and
  so on), accuracy, an estimated rating and an evaluation graph
- Optional, with your own AI provider (Google Gemini, OpenAI, Anthropic, OpenRouter, a local Ollama model
  and others): a short explanation of each move and a coach you can ask questions

The review works without any AI. The app is only for finished games: there is no screen reading, no
overlay and nothing that helps during a live game. Not affiliated with Chess.com or Lichess.

## Install on Windows

You need 64-bit Windows (built and tested on Windows 11) and an internet connection for the first
Stockfish download (about 80 MB).

**Installer:** download `Chess-Coach-0.3.0-setup.exe` from
[Releases](https://github.com/athercodes/stockfish-chess-coach/releases/latest) and run it. It is not
code-signed, so SmartScreen may say "Windows protected your PC". Choose **More info**, then **Run anyway**,
and only do that for a file you downloaded from that page. No administrator rights are needed.

**From source:** needs Git and Node.js (22.12 or a later 22, 24, or 26 and up).

```powershell
git clone https://github.com/athercodes/stockfish-chess-coach.git
cd stockfish-chess-coach
npm ci
npm run dev
```

`npm run package` builds the installer into `release\`. `npm test` runs the tests (the first run downloads
Stockfish).

## Review a game

1. Start the app and let it download Stockfish.
2. Press **Load PGN / FEN**, paste this and load it:

   ```
   1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 g6 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5# 1-0
   ```

3. The review starts by itself; open the **Review** tab. `5... Bxd1` shows up as a blunder: it takes the
   queen and gets mated.

For AI explanations, open **Settings**, tab **AI**, pick a provider, paste your key and press
**Save and test**. See [AI providers and privacy](docs/AI-AND-PRIVACY.md) for costs and for what gets sent.
Press **?** in the app for keyboard shortcuts.

## Known limitations

- **Windows only so far.** It has not been built or tried on macOS or Linux, although the project still has
  some build settings for them.
- **AI explanations can be wrong.** They are checked against the engine for common mistakes, but that
  check is not proof. Trust the engine's evaluation and line over the text. Coach answers are not checked.
- **The AI providers are barely tested for real.** Most testing used a stand-in server. With a real Gemini
  key only the connection test has been tried, and the other providers have not been tried live in this
  version.
- **The estimated rating is a rough guide.** It was calibrated on games by players rated about 700 to 1000.
  Games under 10 moves a side get no rating.
- Move labels and accuracy follow this app's own rules ([how they work](docs/METHODS.md)), so they will not
  match Chess.com or Lichess exactly.
- No auto-update, and a full review can take a while on an older computer.

## About this project

An early version (0.3.0), built with AI assistance (Claude Code). It works for my use case. Bug reports and
pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence and credits

GNU GPL, version 3 or later ([LICENSE](LICENSE)).

- [Stockfish](https://stockfishchess.org/) (GPL-3.0) is not bundled: the app downloads it from its official
  releases when you ask.
- [chessground](https://github.com/lichess-org/chessground), Lichess's board (GPL-3.0)
- [chess.js](https://github.com/jhlywa/chess.js) and [Electron](https://www.electronjs.org/)
- The app icon is this project's own work. Its "thumb up" shape is from Google's Material Icons
  (Apache-2.0).
