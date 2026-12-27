import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const size = { width: 1120, height: 780 };
const videoDir = mkdtempSync(join(tmpdir(), 'linkedout-'));

const browser = await chromium.launch();
const started = Date.now();
const context = await browser.newContext({ viewport: size, recordVideo: { dir: videoDir, size } });
const page = await context.newPage();
await page.goto(new URL('../demo.html', import.meta.url).href);
await page.locator('dialog').evaluate((dialog) => {
  const cursor = document.createElement('div');
  cursor.style.cssText =
    'position:fixed;z-index:99;left:0;top:0;width:22px;height:22px;margin:-11px;border-radius:50%;background:#2229;border:2px solid #fff;pointer-events:none';
  dialog.append(cursor);
  addEventListener('pointermove', (event) => {
    cursor.style.translate = `${event.clientX}px ${event.clientY}px`;
  }, true);
});

const card = page.locator('.card[data-depth="0"]:not(.flying)');
const pause = (ms) => page.waitForTimeout(ms);
const x = size.width / 2;
const still = (name) => page.screenshot({ path: path(`../docs/${name}.png`) });
const drag = async (distance, name) => {
  await page.mouse.move(x, 320, { steps: 12 });
  await page.mouse.down();
  await page.mouse.move(x + distance, 345, { steps: 28 });
  await pause(350);
  if (name) await still(name);
  await page.mouse.up();
};

await card.locator('.work b').waitFor();
await page.mouse.move(x, 320);
const trimStart = (Date.now() - started) / 1000;
await pause(900);
await still('card');
await drag(220, 'keep');
await pause(1000);
await drag(-220);
await pause(900);
await still('undo');
await page.getByRole('button', { name: 'Undo', exact: true }).hover();
await pause(400);
await page.mouse.down();
await page.mouse.up();
await pause(1100);
await page.keyboard.press('ArrowLeft');
await pause(900);
while (await card.count()) {
  await page.keyboard.press('ArrowRight');
  await pause(420);
}
await pause(2600);
await still('end');

const video = page.video();
await context.close();
await browser.close();
execFileSync('ffmpeg', [
  '-loglevel', 'error', '-y', '-ss', String(trimStart), '-i', await video.path(),
  '-vf', 'fps=12,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
  path('../docs/demo.gif'),
]);
console.log('Wrote docs/');
