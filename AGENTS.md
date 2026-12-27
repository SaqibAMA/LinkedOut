# Agent instructions

LinkedOut is a Chrome extension for swiping through your own LinkedIn connections: right keeps, left removes.
There is no build step. If someone asked you to set it up, follow **Setup**. If you are changing code, read **Working on the code**.

## Setup

Chrome only lets a person load an unpacked extension, so you do steps 1, 2 and 5 and walk them through 3 and 4.

1. **Warn them first.** Say this before installing anything, and carry on only if they are fine with it:
   - Removals are real and LinkedIn has no undo. Each one waits 5 seconds before it is sent.
   - LinkedIn's terms prohibit tools like this, and it can restrict accounts that use them.
2. **Clone it somewhere permanent**, not a temp folder. Chrome loads it from there every time, and moving the folder later loses their saved choices.

   ```sh
   git clone https://github.com/SaqibAMA/linkedout.git ~/linkedout
   ```

   If the folder already exists, check that it is this repo and run `git pull` instead.
3. **Ask them to load it.** Give them the absolute path of the clone and these steps:
   1. Open `chrome://extensions`. On macOS you can open it for them with `open -a "Google Chrome" "chrome://extensions"`.
   2. Turn on **Developer mode**, top right.
   3. Click **Load unpacked** and pick the folder that contains `manifest.json`.
   4. Pin LinkedOut from the puzzle piece menu.
4. **Ask them to open it.** They log in to LinkedIn in that Chrome profile, then click the LinkedOut icon. A deck of their connections should appear.
5. **Tell them to try one removal first**, on someone they don't mind losing, and to check on LinkedIn that the person is gone.

To show them the interface before installing, open `demo/index.html` in a browser. It uses mock people and no network.

### Updating

Run `git pull`, then ask them to click the reload icon on LinkedOut in `chrome://extensions` and refresh their LinkedIn tab.

### When it doesn't work

| What they see | What to do |
|---|---|
| "Log in to LinkedIn" or "rejected the session" | Log in again in the same Chrome profile, then refresh the tab |
| "rate limiting you" | Stop for the day. Don't look for a way around it |
| "did not confirm removing" | Check that person's profile. If they are still connected, the endpoint in `src/api.js` has probably changed |
| "LinkedIn returned an error" | The endpoint in `src/api.js` has probably changed |
| Nothing happens on click | Reload the extension and refresh the tab |

## Rules

- Never swipe, remove a connection or call a LinkedIn endpoint on someone's behalf unless they asked for that exact removal.
- Never read, print or copy their LinkedIn cookies. The extension uses the browser session and needs no credentials.
- Don't weaken the undo window, the gap between removals or the rate limit pause.

## Working on the code

```sh
npm install
npx playwright install chromium
npm test
```

The tests load the real extension in Chromium and fake every linkedin.com request. Keep it that way: tests must never reach the real site.

- `manifest.json` stays at the repo root. Chrome derives the extension's identity from the folder it loads, so moving it wipes everyone's saved choices.
- `src/api.js` and `src/app.js` are injected as classic scripts, in that order. They can't use `import`.
- `src/api.js` is the only file that knows LinkedIn's URLs and response shapes. `demo/index.html` mocks its three functions, so change both together.
- Text from LinkedIn goes in with `textContent`, never `innerHTML`.
- `npm run demo` rebuilds `docs/` and needs `ffmpeg`. Run it when the interface changes.
