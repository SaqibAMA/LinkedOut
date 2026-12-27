const CONNECTIONS_URL = 'https://www.linkedin.com/mynetwork/invite-connect/connections/';

async function openSwiper(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['src/api.js', 'src/app.js'] });
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => globalThis.LinkedInSwipe.toggle(),
  });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.url?.startsWith('https://www.linkedin.com/')) return openSwiper(tab.id);

  const { id } = await chrome.tabs.create({ url: CONNECTIONS_URL });
  chrome.tabs.onUpdated.addListener(function onUpdated(tabId, change) {
    if (tabId !== id || change.status !== 'complete') return;
    chrome.tabs.onUpdated.removeListener(onUpdated);
    openSwiper(id);
  });
});
