# حرف وتحدّي ⚡ — Arabic multiplayer word challenge

A mobile-first browser game for **two players** (Socket.IO / Node.js):
- Private invite links and six-character room codes
- **Race:** independent answers, with a live progress bar and extra points for the fastest finisher
- **Team:** one shared set of five answers, collaboratively solved
- 16 curated Arabic letters; each has valid person, country, fruit, object, and animal entries
- Arabic spelling normalization, immediate validation, 60/90/120-second rounds
- 3, 5, 8, or 10 rounds per match, no letter repeated in a match
- Cumulative scores, live timer, results, examples, and rematch

## Running locally

```bash
npm install
npm start
```
Open http://localhost:3000 on your device or deploy to a Node.js host with WebSockets enabled.
Run tests with `npm test` (Node.js 20+).

Rooms and score history currently live in server memory and expire after six hours. App restarts reset active rooms. The dictionary includes common answers, not every possible valid word; a less common answer may not be recognized.
