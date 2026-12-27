import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, beforeEach } from 'node:test';
import { runInThisContext } from 'node:vm';

const source = readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');

globalThis.document = { cookie: 'a=b; JSESSIONID="ajax:123"; c=d' };
let calls, replies;
globalThis.fetch = async (url, options) => {
  calls.push({ url, ...options });
  const { status = 200, body = {} } = replies.shift();
  return {
    status, ok: status < 300, redirected: false,
    json: async () => body, text: async () => String(body),
  };
};
let api;
beforeEach(() => {
  calls = []; replies = [];
  delete globalThis.LinkedInApi;
  runInThisContext(source);
  api = globalThis.LinkedInApi;
});

const person = { id: 'ACoAB', publicId: 'alice', name: 'Alice Doe', connectionUrn: 'urn:li:fsd_connection:ACoAB' };

test('lists connections, keeping hidden profiles so offsets stay right', async () => {
  replies = [{ body: {
    data: { '*elements': ['urn:li:fsd_connection:ACoAB', 'urn:li:fsd_connection:ACoAC'] },
    included: [
      { entityUrn: 'urn:li:fsd_profile:ACoAB', firstName: 'Alice', lastName: 'Doe', headline: { text: 'Builder' },
        publicIdentifier: 'alice', profilePicture: { displayImageReference: { vectorImage: { rootUrl: 'https://m/', artifacts: [
          { width: 800, fileIdentifyingUrlPathSegment: '800' }, { width: 100, fileIdentifyingUrlPathSegment: '100' },
          { width: 400, fileIdentifyingUrlPathSegment: '400' }] } } } },
      { entityUrn: 'urn:li:fsd_connection:ACoAB', createdAt: 5, '*connectedMemberResolutionResult': 'urn:li:fsd_profile:ACoAB' },
      { entityUrn: 'urn:li:fsd_connection:ACoAC', createdAt: 4, connectedMember: 'urn:li:fsd_profile:ACoAC' },
    ] } }];
  const [alice, hidden] = await api.listConnections({ start: 0, count: 40 });
  assert.deepEqual(alice, { ...person, headline: 'Builder', photoUrl: 'https://m/400', profileUrl: 'https://www.linkedin.com/in/alice/', connectedAt: 5 });
  assert.equal(hidden.id, 'ACoAC');
  assert.equal(hidden.name, 'LinkedIn member');
  assert.equal(calls[0].headers['csrf-token'], 'ajax:123');
});

test('picks the latest current job and first school, trying the next decoration on 400', async () => {
  const included = [
    { entityUrn: 'p', '*profilePositionGroups': 'gs', '*profileEducations': 'es' },
    { entityUrn: 'gs', '*elements': ['g1'] }, { entityUrn: 'g1', '*profilePositionInPositionGroup': 'ps' },
    { entityUrn: 'ps', '*elements': ['past', 'old', 'now'] },
    { entityUrn: 'past', title: 'Intern', companyName: 'Z', dateRange: { start: { year: 2025 }, end: { year: 2026 } } },
    { entityUrn: 'old', title: 'Advisor', companyName: 'Y', dateRange: { start: { year: 2015 } } },
    { entityUrn: 'now', title: 'CEO', companyName: null, '*company': 'c', dateRange: { start: { year: 2024 } } },
    { entityUrn: 'c', name: 'Acme' }, { entityUrn: 'es', '*elements': ['e'] }, { entityUrn: 'e', schoolName: 'MIT' },
  ];
  replies = [{ status: 400 }, { body: { data: { '*elements': ['p'] }, included } }];
  assert.deepEqual(await api.getDetails(person), { company: 'Acme', title: 'CEO', school: 'MIT' });
  assert.match(calls[1].url, /Entities-107/);
});

test('reads plain JSON too', async () => {
  replies = [{ body: { elements: [{
    profilePositionGroups: { elements: [{ company: { name: 'Acme' }, profilePositionInPositionGroup: { elements: [{ title: 'CEO' }] } }] },
  }] } }];
  assert.deepEqual(await api.getDetails(person), { company: 'Acme', title: 'CEO', school: null });
});

test('counts connections and rejects a reply without a number', async () => {
  replies = [{ body: { data: { numConnections: 812 } } }, { body: { data: {} } }];
  assert.equal(await api.countConnections(), 812);
  await assert.rejects(api.countConnections(), /how many/);
});

test('removal stops at the first confirmed success', async () => {
  replies = [{ status: 200 }];
  await api.removeConnection(person);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body), { connectionUrn: person.connectionUrn });
});

test('a 200 without a success marker is not a removal', async () => {
  replies = [{ status: 400 }, { body: '1:E{"digest":"x"}' }];
  await assert.rejects(api.removeConnection(person), /did not confirm/);
  replies = [{ status: 400 }, { body: '"Connection removed"' }];
  await api.removeConnection(person);
});

test('a 429 blocks every later call without sending it', async () => {
  replies = [{ status: 429 }];
  await assert.rejects(api.removeConnection(person), /rate limiting/);
  await assert.rejects(api.listConnections({ start: 0, count: 40 }), /rate limiting/);
  assert.equal(calls.length, 1);
});
