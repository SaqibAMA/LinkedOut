# LinkedOut

Swipe through your LinkedIn connections. Right to keep, left to remove.

> [!CAUTION]
> **Using this can get your LinkedIn account restricted or permanently banned.**
> LinkedIn's terms prohibit tools like this. The more people you remove in one go, the more you stand out, and there is no daily cap to stop you.
> Don't use it on an account you can't afford to lose.

![Swiping through mock connections, undoing a removal and reaching the end of the deck](docs/demo.gif)

| The card | Keep | Changed your mind | Done |
|---|---|---|---|
| ![A connection card with photo, tagline, workplace and school](docs/card.png) | ![Dragging a card right shows a Keep badge](docs/keep.png) | ![A toast offers Undo before the removal is sent](docs/undo.png) | ![The end of the deck with totals](docs/end.png) |

Everyone in these pictures is made up.

## Try it without LinkedIn

Clone the repo and open `demo/index.html`. It runs the real UI on mock people, with no extension and no network.
Add `?fail=remove` or `?fail=list` to the URL to see the error screens.

## Installing it

**Point your agent at [AGENTS.md](AGENTS.md).** Paste this into Claude Code, Codex, Cursor or whatever you use:

```
Set up LinkedOut for me. Follow the Setup section of https://raw.githubusercontent.com/SaqibAMA/linkedout/main/AGENTS.md
```

It clones the repo, tells you what to click in Chrome and helps if something breaks.

### By hand

1. Clone this repo.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder.
4. Log in to LinkedIn, then click the LinkedOut icon in the toolbar.

| Key | |
|---|---|
| `→` | Keep |
| `←` | Remove |
| `Z` | Undo |
| `Esc` | Close |

Dragging and the buttons work too. The name on a card opens their profile.

## Before you swipe

- **Removals are real.** LinkedIn has no undo, so each one waits 5 seconds before it is sent. After that, you'd have to send a new invite.
- **The built-in limits don't make it safe.** Removals go out at least 2 seconds apart, and everything pauses for 15 minutes if LinkedIn rate limits you. Your account can still be restricted or banned. If you get rate limited, stop for the day.
- **It can break any day.** It uses LinkedIn's undocumented web endpoints. The tests run against a fake LinkedIn, so try it on one person first.

LinkedOut is not affiliated with LinkedIn.

## Your data

There is no server and no analytics. The extension only talks to linkedin.com, using the session you are already logged in to.
Your choices, your place in the deck and the cards still waiting are saved in this browser (`chrome.storage.local`).
Removing the extension deletes them.

## Picking up where you left off

A refresh deals the card you were on, checks the top of the list for new connections, then jumps back to your place.
A removal that was not sent yet is cancelled, and that person is dealt again.

The bar under the header and the "left" count show how far you are. They stay hidden if LinkedIn doesn't return your total.

## Tests and demo

```sh
npm install
npx playwright install chromium
npm test
npm run demo
```

`npm test` loads the real extension in Chromium and answers every linkedin.com request with a fake, so it never touches the real site.
`npm run demo` records `demo/index.html` and rebuilds everything in `docs/`. It needs `ffmpeg`.

## Layout

```
AGENTS.md          setup and code instructions for agents
manifest.json      load the folder containing this in Chrome
src/
  background.js    the toolbar button
  app.js, app.css  the deck, swiping, undo and saved progress
  api.js           the LinkedIn calls. When something breaks, look here first
demo/
  index.html       the real UI on mock people
  record.mjs       records the GIF and pictures into docs/
test/
  api.test.mjs         parsing and removal checks
  extension.test.mjs   the real extension against a fake LinkedIn
docs/              pictures for this README
```
