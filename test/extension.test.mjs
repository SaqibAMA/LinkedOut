import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const extension = fileURLToPath(new URL('..', import.meta.url));
const CONNECTIONS = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';
const PAGE_HEADERS = {
  'set-cookie': 'JSESSIONID="ajax:42"; Path=/; Secure',
  'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'",
};

const connectedAt = (id) => (id.startsWith('New') ? 2e12 + Number(id.slice(3)) : 1.6e12 - 1e6 * Number(id));

async function launch(t, total) {
  const linkedin = {
    people: Array.from({ length: total }, (_, index) => String(index)),
    removals: [],
    listStarts: [],
    rateLimited: false,
    countBroken: false,
  };
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  t.after(() => context.close());

  // Every request is answered here or aborted. Nothing reaches the real LinkedIn.
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol === 'chrome-extension:') return route.continue();
    if (url.host !== 'www.linkedin.com') return route.abort();
    if (request.url() === CONNECTIONS) {
      return route.fulfill({ contentType: 'text/html', headers: PAGE_HEADERS, body: '<h1>Fake LinkedIn</h1>' });
    }
    if (linkedin.rateLimited) return route.fulfill({ status: 429 });
    if (request.headers()['csrf-token'] !== 'ajax:42') return route.fulfill({ status: 403 });

    if (url.pathname.endsWith('/dash/connections')) {
      const start = Number(url.searchParams.get('start'));
      linkedin.listStarts.push(start);
      const page = linkedin.people.slice(start, start + Number(url.searchParams.get('count')));
      return route.fulfill({
        json: {
          data: { '*elements': page.map((id) => `urn:li:fsd_connection:${id}`) },
          included: page.flatMap((id) => [
            { entityUrn: `urn:li:fsd_connection:${id}`, createdAt: connectedAt(id), '*connectedMemberResolutionResult': `urn:li:fsd_profile:${id}` },
            { entityUrn: `urn:li:fsd_profile:${id}`, firstName: 'Person', lastName: id, headline: 'Hello', publicIdentifier: `person-${id}` },
          ]),
        },
      });
    }
    if (url.pathname.endsWith('/connectionsSummary') && !linkedin.countBroken) {
      return route.fulfill({ json: { data: { numConnections: linkedin.people.length } } });
    }
    if (url.pathname.endsWith('/dash/profiles')) {
      return route.fulfill({
        json: {
          elements: [{
            profilePositionGroups: { elements: [{ profilePositionInPositionGroup: { elements: [{ title: 'CEO', companyName: 'Acme' }] } }] },
            profileEducations: { elements: [{ schoolName: 'Alder State' }] },
          }],
        },
      });
    }
    if (url.pathname.endsWith('/dash/memberRelationships')) {
      const id = request.postDataJSON().connectionUrn.split(':').at(-1);
      linkedin.removals.push(id);
      linkedin.people = linkedin.people.filter((person) => person !== id);
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ status: 404 });
  });

  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = await context.newPage();
  const toggle = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://www.linkedin.com/*' });
      await openSwiper(tab.id);
    });
  const card = page.locator('.card[data-depth="0"]:not(.flying)');
  const left = page.locator('[data-ref=leftCount]');
  const end = page.locator('.panel[data-state="end"]');

  return {
    linkedin,
    page,
    card,
    left,
    toggle,
    refresh: async () => {
      await page.goto(CONNECTIONS);
      await toggle();
    },
    top: async () => {
      await card.or(end).first().waitFor();
      return (await end.isVisible()) ? null : (await card.locator('h2').textContent()).replace('Person ', '');
    },
  };
}

test('swipes, undoes, removes and backs off when rate limited', async (t) => {
  const { linkedin, page, card, left, toggle, refresh, top } = await launch(t, 95);
  await refresh();
  assert.equal(await top(), '0');
  await card.locator('.work b').waitFor();
  assert.match(await card.innerText(), /Acme[\s\S]*CEO[\s\S]*Alder State/);

  await left.getByText('95', { exact: true }).waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await left.textContent(), '93');
  await page.keyboard.press('z');
  assert.equal(await left.textContent(), '94');
  assert.equal(await top(), '1');
  await page.waitForTimeout(6000);
  assert.deepEqual(linkedin.removals, []);

  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(6000);
  assert.deepEqual(linkedin.removals, ['1']);

  await refresh();
  assert.equal(await top(), '2');
  assert.equal(await page.locator('[data-ref=keptCount]').textContent(), '1');

  await left.getByText('93', { exact: true }).waitFor();
  assert.equal(await page.locator('progress').evaluate(({ value, max }) => `${value}/${max}`), '2/95');

  linkedin.rateLimited = true;
  await page.keyboard.press('ArrowLeft');
  await page.locator('.panel', { hasText: 'rate limiting' }).waitFor({ timeout: 10000 });
  linkedin.rateLimited = false;
  await toggle();
  await toggle();
  await page.getByRole('button', { name: 'Keep swiping' }).click();
  assert.equal(await top(), '2');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(6000);
  assert.deepEqual(linkedin.removals, ['1']);
});

test('a refresh resumes in place and deals everyone exactly once', async (t) => {
  const { linkedin, page, left, refresh, top } = await launch(t, 300);
  const kept = [];
  const keep = async () => {
    const id = await top();
    if (id === null) return false;
    await page.keyboard.press('ArrowRight');
    kept.push(id);
    return true;
  };

  linkedin.countBroken = true;
  await refresh();
  for (let i = 0; i < 130; i++) await keep();
  assert.equal(await top(), '130');
  assert.equal(await left.isVisible(), false);
  linkedin.countBroken = false;
  await page.keyboard.press('ArrowLeft');
  await keep();

  linkedin.people = ['New2', 'New1', ...linkedin.people.slice(12)];
  await refresh();
  assert.equal(await top(), '130');
  await keep();
  assert.equal(await top(), '132');

  await keep();
  await page.keyboard.press('z');
  kept.pop();
  await refresh();
  assert.equal(await top(), '132');

  linkedin.listStarts.length = 0;
  while (await keep());
  assert.equal(await left.textContent(), '0');
  assert.ok(Math.min(...linkedin.listStarts.filter((start) => start > 0)) > 100);
  assert.deepEqual(kept.toSorted(), [...Array.from({ length: 300 }, (_, index) => String(index)), 'New1', 'New2'].sort());
  assert.deepEqual(linkedin.removals, []);
});
