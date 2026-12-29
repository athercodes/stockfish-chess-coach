# AI providers and privacy

The AI part is optional. The default is none, and the Stockfish review works fully without it.

One setting, **Your AI** (Settings, tab **AI**), is used for both move descriptions and the coach.

![The AI settings tab](images/ai-setup.png)

## Providers

| Choice                            | Cost                         | What leaves your computer                                 |
| --------------------------------- | ---------------------------- | --------------------------------------------------------- |
| Google Gemini                     | free tier or paid            | the data listed under Privacy, to Google                  |
| OpenAI                            | paid, billed to your account | the same, to OpenAI                                       |
| Anthropic API                     | paid, billed per use         | the same, to Anthropic                                    |
| OpenRouter                        | free and paid models         | the same, to OpenRouter and the company running the model |
| Another OpenAI-compatible address | depends on the server        | the same, to that address                                 |
| Ollama on this computer           | free                         | nothing, with a local model                               |
| Claude Code (advanced)            | uses your Claude plan        | the same, to Anthropic through your `claude` program      |

For Gemini and Ollama, descriptions are requested automatically after a review (you can switch that off).
For the others you press a button, or opt in to automatic requests.

## Setting up a Gemini key

1. Open **Settings**, tab **AI**, and choose **Google Gemini**.
2. Press **Get a free key from Google AI Studio** and sign in.
3. Press **Create API key**, then copy the whole key with the copy icon.
4. Paste it into the app, read and tick the box, and press **Save and test**.

Free keys have rate limits.

### Google's terms

Read the [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms) yourself; they can change.

- "You must be 18 years of age or older to use the APIs."
- Two rules address whoever offers an app that uses the API. "You also will not use the Services as part
  of a website, application, or other service (collectively, "API Clients") that is directed towards or is
  likely to be accessed by individuals under the age of 18." And: "You may use only Paid Services when
  making API Clients available to users in the European Economic Area, Switzerland, or the United
  Kingdom." If you are there, check what this means for you before relying on a free key.
- On unpaid use, "human reviewers may read, annotate, and process your API input and output."

## Privacy

- **Chess.com or Lichess:** only when you import. The app sends the username or game link you give it and
  downloads public games. No password is involved.
- **GitHub:** to list and download Stockfish releases (first start and the Engines window).
- **Your AI provider** (only if you set one up, after you agree):
  - for descriptions: facts about each move worked out on your computer (the move, evaluations, threats,
    the engine's line) and your rating level;
  - for the coach: your question and the earlier chat, the position, the game's moves and comments so
    far and its result, which side you played, engine results, your rating, goals and preferred answer
    length. Player names, dates and event names are not sent;
  - "Save and test" and the model list send your key and a small test question.
- API keys are stored encrypted on this computer using Windows' secure storage, and a key is only sent to
  the address it was saved for.
- Games, reviews and settings are files in your user data folder. The app has **no telemetry** and no
  update check.
- With Claude Code, coach chats also appear in your Claude Code history.
