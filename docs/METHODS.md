# How Chess Coach rates moves, accuracy and games

Everything below is computed on your computer from Stockfish's evaluations. No AI model decides a class,
an accuracy or a rating. An AI, if you set one up, only writes words about facts the app has already
worked out (section 6).

## 1. What the engine provides

When a game is reviewed, Stockfish evaluates every position of the main line and, for each position, its
**two best moves** (MultiPV 2). From these the app stores, per move: the evaluation before and after, the
engine's best and second-best move with their evaluations, and the engine's follow-up lines.

**Review quality** is a fixed number of searched positions ("nodes") per position: Fast 200,000, Standard
1,000,000 (default), Deep 3,000,000. The review runs up to four engine processes, each with one thread and a
small cleared memory (`ucinewgame` before every position). So the result depends neither on timing nor on
how many processes ran: **reviewing the same game again on the same computer, with the same engine and
quality, gives the same result.** This holds for a node budget or a fixed depth, **not** for "time per move",
which depends on how busy the computer is. An engine that ignores node limits or `ucinewgame` still works,
without that promise. A different computer or engine version can give slightly different numbers.

## 2. Win chance and loss

An evaluation in centipawns is converted to a _winning chance_ on a -1..1 scale
`2 / (1 + exp(-0.00368208 * cp)) - 1` (Lichess's published curve; a forced mate counts as +1 / -1).
The **loss** of a move is the drop in the mover's winning chance between the best move and the move played
(0 when the played move is the engine's best). When the played move was the engine's **second** choice, its
value is read from the second line of the same search, which is much less noisy than comparing two searches.

## 3. Classes

Limits are on the loss scale above (0.1 = 5 points of expected score). They are twice Chess.com's published
expected-points limits and can be changed in Settings.

| Class | Rule |
|---|---|
| Best | the engine's first choice, or a loss <= 0.01 |
| Excellent | loss <= 0.04 |
| Good | loss < 0.1 |
| Inaccuracy | loss >= 0.1 |
| Mistake | loss >= 0.2 |
| Blunder | loss >= 0.4 **and a U-turn**: afterwards the mover is no longer clearly winning (winning chance < 0.5) and the game was not already clearly lost (> -0.6). A loss of 0.8 or more is always a blunder. A big loss that still leaves the mover clearly winning (or happens in a lost game) is a **mistake**. |
| Miss | a mistake-sized loss right after the opponent made a blunder, from a position that was better for the mover (winning chance >= 0.15, about +0.8 pawns); **or** a forced mate in 3 or fewer was there and the move played has no forced mate any more (this replaces any class better than Mistake; mating by a longer route is not penalised, and accuracy is unaffected) |
| Great | the best (or equal-best) move when the next-best move is at least 0.25 worse; never a recapture, never when the position is already decided (winning chance beyond 0.8 either way), never with 1-2 legal moves |
| Brilliant | a move within 0.04 of best that gives up at least 3 points of material along the engine's line, from a position that was not already winning (<= 0.7) and that leaves the mover no worse than slightly worse (>= -0.1) |

A move with one legal reply is always "best".

## 4. Accuracy

This follows Lichess's published code (`AccuracyPercent`). It is **not** Chess.com's CAPS (not public).

- Win percent for accuracy: evaluations are capped at +-10 pawns and a forced mate counts as 10 pawns.
  (Move classes, above, do not use this cap.)
- Per move: `103.1668 * exp(-0.04354 * (winBefore - winAfter)) - 3.1669 (+1)`, capped 0..100, and 100 for
  the engine's best move.
- Each move is weighted by how much the game was swinging around it (the spread of win percent in a small
  window of positions, between 0.5 and 12).
- A player's accuracy is the average of the weighted mean and the harmonic mean of their move accuracies.

**What we changed from Lichess:** in the harmonic mean a move never counts for less than **10** (Lichess: 1).
With 1, a single move scoring 0 takes about 20 points off a long game; before 0.3.0 we used 0.01, and one
such move could halve a score.

## 5. Estimated game rating

There is no public formula for Chess.com's "Game Rating" and accuracy alone says little about rating. The
figure is therefore shown as approximate, rounded to 50, with a range, for example "about 950 (750 to 1150)".

- **With the players' Elo from the game file** (WhiteElo / BlackElo): the rating starts there and moves by
  `8 x (accuracy - typical accuracy at that Elo)`, at most +-200, less in short games (scaled by
  `moves / (moves + 15)`). Range +-200 from 30 moves a side, +-300 from 15 to 29.
- **Without Elo:** `900 + 15 x (accuracy - B)`, kept within 400..1800, range +-400, labelled "very rough".
- **Short games:** 10 to 14 moves a side are marked "short game, unreliable" (range +-400). Under 10 moves
  there is no estimate.
- **Typical accuracy** is the line `B at Elo 900, +1.8 points per 100 Elo` (never below 25 or above 97).
  **B = 75** was measured with this formula at Standard quality: 36 player results of 20 or more moves, from
  25 real games of one player, average 74.6% (spread 9.6 points) at an average Elo of 878. Almost all of the
  players are rated 700 to 1000, so it describes that band only. **The slope of 1.8 is an assumption**:
  games from one rating band cannot show how accuracy changes across ratings.

Higher accuracy never gives a lower figure, and the same game always gives the same figure. Treat it as a
rough guide for club players. It is not a rating, not FIDE and not Chess.com's number.

## 6. AI move descriptions

The app writes no descriptions of its own. With no AI set up you see the class, the evaluation, the best
move and the engine's line. With an AI set up, a whole game is described in as few requests as possible.

**Facts in.** For each move the app works out, with chess.js and the engine's lines: whether the mover was
in check, the move and the one before it, its class, the evaluation before and after, what the move does
(captures, attacks, castles, gives check), what the opponent was threatening, what the engine's answer
does, pieces left to be taken, material that changes hands along the engine's line, a forced mate, and what
the better move would have done. The AI gets these facts and your rating level, not the PGN headers or
comments. It is told to use nothing else.

**Checked on the way out.** A text is rejected if it is empty, longer than 500 characters, or contains
a web address or markup. Otherwise it is checked, sentence by sentence:

- **Moves and squares:** every one named must be in that move's facts.
- **Evaluations and mates:** a number must be one of the facts' evaluations; "mate in N" must match.
- **Checks:** "in check", "was checked" or "escapes the check" need the player to have been in check.
  "Gives check" needs a checking move: the one played, or one with "+" or "#" in the reply, line or better
  move that the sentence is about.
- **Castling:** only when the facts contain it, for that side and wing. Looking ahead ("prepares to
  castle") is allowed when the move itself is not castling.
- **Pieces won or lost:** "wins the rook", "the knight hangs", "drops a piece" and the like need that
  piece to be taken, threatened or given up in the facts. The side that does it is read from the sentence
  (White, Black, you, your opponent, or else the side that plays the move spoken of), so the piece must be
  the right side's; a named square must be the facts' square. "A piece up" or "a pawn down" must fit the
  same way. A fork must be given by that side and name only the forked pieces. Where the side cannot be
  told, it is not checked.
- **Tactic words:** fork, pin, skewer, discovered attack, double attack, back rank, stalemate, promotion
  and sacrifice need the facts to show them.
- **Who is better:** winning, lost, better, worse, equal, ahead or crushed must fit the named side and
  one of the two evaluations; a "forced win" needs a mate score or an evaluation of at least 5 pawns.

A rejected text is asked for once more with the reason. If it fails again it is not shown ("No reliable
description for this move", with a Retry button). Missing answers are asked for again, a rate limit is
waited out once if it is short, and what has arrived is kept if you cancel. Descriptions are stored with
the game and asked for again only when a move's facts change.

**What the check cannot do.** It looks for the most common kinds of wrong statement (moves, squares,
numbers, check, castling, pieces won or lost, forks and similar words, who is better). It reads certain
words and patterns, not meaning, so it is not proof that a text is right: wrong statements can still get
through (a plan, a weakness, a reason, "safe", "not in check", a claim whose subject it cannot tell), and
now and then a true sentence is rejected. The engine's evaluation and line above the text are the ones to
trust. Answers in the Coach tab are not checked this way; the coach is given engine results and told to
quote only those.

## 7. Known limits

- Evaluations come from a limited search, so classes near a limit can change with a deeper review or a
  different engine version. Identical repeat results mean stable, not correct.
- AI descriptions can be wrong even when they pass the check (section 6).
- Great / brilliant / miss are heuristics; Chess.com's exact rules are not public.
- Accuracy's floor of 10 is our own judgement, not a published value.
- The profile rating uses one speed only (rapid, else blitz, else bullet, whichever first has 10 of your
  games among your last 100 dated ones), the median of the newest 20, because the speeds have different
  ratings.
- The rating's baseline comes from low-rated club games and its slope is assumed; it is least reliable
  above about 1500.
- Reviews made before 0.3.0 used other settings and formulas. They are not mixed in: they are marked as
  needing a new review.
- Live lines are searched separately from the review. On a reviewed position of the game's main line their
  marks follow the review (played move: its class; review's best: Best; others at most Excellent) and the
  evaluation bar shows the review's value; the Analysis panel's numbers stay live.
