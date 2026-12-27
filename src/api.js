globalThis.LinkedInApi ??= (() => {
  const DETAILS_GAP_MS = 1200;
  const TIMEOUT_MS = 20000;
  const BLOCK_MS = 15 * 60 * 1000;
  const RATE_LIMITED = 'LinkedIn is rate limiting you. Take a break and come back later.';
  const PROFILE_DECORATIONS = [93, 107, 109, 101];
  const REMOVE_ACTION = 'com.linkedin.sdui.mynetwork.RemoveConnectionVanityName';

  let blockedUntil = 0;
  let decorationIndex = 0;
  let detailsQueue = Promise.resolve();

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function request(path, { headers, ...options } = {}) {
    if (Date.now() < blockedUntil) throw new Error(RATE_LIMITED);
    const csrf = document.cookie.match(/JSESSIONID="?([^";]+)"?/)?.[1];
    if (!csrf) throw new Error('Log in to LinkedIn, then try again.');

    const response = await fetch(path, {
      credentials: 'include',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...options,
      headers: { 'csrf-token': csrf, ...headers },
    }).catch(() => {
      throw new Error('LinkedIn did not respond. Check your connection and try again.');
    });
    if (response.status === 429 || response.status === 999) {
      blockedUntil = Date.now() + BLOCK_MS;
      throw new Error(RATE_LIMITED);
    }
    if (response.status === 401 || response.status === 403 || response.redirected) {
      throw new Error('LinkedIn rejected the session. Reload the page or log in again.');
    }
    return response;
  }

  async function voyager(path) {
    const response = await request(`/voyager/api${path}`, {
      headers: {
        accept: 'application/vnd.linkedin.normalized+json+2.1',
        'x-restli-protocol-version': '2.0.0',
      },
    });
    if (!response.ok) {
      throw Object.assign(new Error(`LinkedIn returned an error (${response.status}).`), { status: response.status });
    }
    return reader(await response.json());
  }

  function reader(payload) {
    const byUrn = new Map((payload.included ?? []).map((entity) => [entity.entityUrn, entity]));
    const get = (node, key) => {
      const urn = node?.[`*${key}`];
      return (urn && byUrn.get(urn)) ?? node?.[key] ?? null;
    };
    const list = (node) =>
      (node?.['*elements']?.map((urn) => byUrn.get(urn)) ?? node?.elements ?? []).filter(Boolean);
    return { root: payload.data ?? payload, byUrn, get, list };
  }

  const text = (value) => (typeof value === 'string' ? value : value?.text) || '';

  function photoUrl(profile) {
    const reference = profile?.profilePicture?.displayImageReference;
    const image = reference?.vectorImage ?? reference;
    if (!image?.rootUrl || !image.artifacts?.length) return null;
    const artifacts = [...image.artifacts].sort((a, b) => a.width - b.width);
    const best = artifacts.find(({ width }) => width >= 400) ?? artifacts.at(-1);
    return image.rootUrl + best.fileIdentifyingUrlPathSegment;
  }

  async function listConnections({ start, count }) {
    const params = new URLSearchParams({
      decorationId: 'com.linkedin.voyager.dash.deco.web.mynetwork.ConnectionListWithProfile-16',
      count,
      q: 'search',
      sortType: 'RECENTLY_ADDED',
      start,
    });
    const { root, byUrn, get, list } = await voyager(`/relationships/dash/connections?${params}`);

    return list(root).map((connection) => {
      const profile =
        get(connection, 'connectedMemberResolutionResult') ?? byUrn.get(connection.connectedMember);
      const id = (profile?.entityUrn ?? connection.connectedMember ?? connection.entityUrn).split(':').at(-1);
      const publicId = profile?.publicIdentifier ?? null;
      return {
        id,
        publicId,
        connectionUrn: connection.entityUrn,
        name: [text(profile?.firstName), text(profile?.lastName)].filter(Boolean).join(' ') || 'LinkedIn member',
        headline: text(profile?.headline),
        photoUrl: photoUrl(profile),
        profileUrl: `https://www.linkedin.com/in/${encodeURIComponent(publicId ?? id)}/`,
        connectedAt: connection.createdAt ?? null,
      };
    });
  }

  async function countConnections() {
    const { root } = await voyager('/relationships/connectionsSummary');
    if (!Number.isInteger(root.numConnections)) throw new Error('LinkedIn did not say how many connections you have.');
    return root.numConnections;
  }

  async function fetchProfile(identity) {
    for (;;) {
      const params = new URLSearchParams({
        q: 'memberIdentity',
        memberIdentity: identity,
        decorationId: `com.linkedin.voyager.dash.deco.identity.profile.FullProfileWithEntities-${PROFILE_DECORATIONS[decorationIndex]}`,
      });
      try {
        return await voyager(`/identity/dash/profiles?${params}`);
      } catch (error) {
        const unsupported = error.status === 400 || error.status === 410;
        if (!unsupported || decorationIndex === PROFILE_DECORATIONS.length - 1) throw error;
        decorationIndex += 1;
      }
    }
  }

  function parseDetails({ root, get, list }) {
    const profile = list(root)[0];
    const startOf = ({ dateRange }) => (dateRange?.start?.year ?? 0) * 12 + (dateRange?.start?.month ?? 0);

    const position = list(get(profile, 'profilePositionGroups'))
      .flatMap((group) =>
        list(get(group, 'profilePositionInPositionGroup')).map((item) => ({
          title: text(item.title) || null,
          company: text(item.companyName) || get(item, 'company')?.name || get(group, 'company')?.name || null,
          dateRange: item.dateRange,
        })),
      )
      .filter(({ dateRange }) => !dateRange?.end)
      .sort((a, b) => startOf(b) - startOf(a))[0];
    const education = list(get(profile, 'profileEducations'))[0];

    return {
      company: position?.company ?? null,
      title: position?.title ?? null,
      school: text(education?.schoolName) || get(education, 'school')?.name || null,
    };
  }

  function getDetails({ id, publicId }) {
    const result = detailsQueue.then(async () => parseDetails(await fetchProfile(publicId ?? id)));
    detailsQueue = result.catch(() => {}).then(() => sleep(DETAILS_GAP_MS));
    return result;
  }

  async function removeWithVoyager(connectionUrn) {
    const params = new URLSearchParams({
      action: 'removeFromMyConnections',
      decorationId: 'com.linkedin.voyager.dash.deco.relationships.MemberRelationship-34',
    });
    const response = await request(`/voyager/api/relationships/dash/memberRelationships?${params}`, {
      method: 'POST',
      headers: {
        accept: 'application/vnd.linkedin.normalized+json+2.1',
        'content-type': 'application/json; charset=UTF-8',
        'x-restli-protocol-version': '2.0.0',
      },
      body: JSON.stringify({ connectionUrn }),
    });
    return response.ok;
  }

  async function removeWithPageAction(publicId) {
    const requestedArguments = {
      $type: 'proto.sdui.actions.requests.RequestedArguments',
      payload: { disconnectVanityName: publicId, closeCurrentMenuOnCompletion: true },
      requestedStateKeys: [],
      requestMetadata: { $type: 'proto.sdui.common.RequestMetadata' },
    };
    const params = new URLSearchParams({
      sduiid: REMOVE_ACTION,
      parentSpanId: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(8)))),
    });
    const response = await request(`/flagship-web/rsc-action/actions/server-request?${params}`, {
      method: 'POST',
      headers: {
        accept: '*/*',
        'content-type': 'application/json',
        'x-li-rsc-stream': 'true',
        'x-li-anchor-page-key': 'd_flagship3_people_connections',
      },
      body: JSON.stringify({
        requestId: REMOVE_ACTION,
        serverRequest: {
          requestId: REMOVE_ACTION,
          requestedArguments,
          isApfcEnabled: false,
          isStreaming: false,
          rumPageKey: '',
        },
        states: [],
        requestedArguments: { ...requestedArguments, states: [], screenId: '' },
      }),
    });
    // This endpoint answers 200 even when the removal fails; only the body tells.
    return response.ok && /Connection removed|ToastPresetCategory_SUCCESS/.test(await response.text());
  }

  async function removeConnection({ name, connectionUrn, publicId }) {
    if (await removeWithVoyager(connectionUrn)) return;
    if (publicId && (await removeWithPageAction(publicId))) return;
    throw new Error(`LinkedIn did not confirm removing ${name}. Check their profile before trying again.`);
  }

  return { listConnections, countConnections, getDetails, removeConnection };
})();
