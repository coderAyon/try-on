import { getSettings, addFrameToHistory } from '../utils/storage';
import { ExtensionMessage } from '../types';

/**
 * Setup Context Menus on Installation (removeAll prevents duplicate ID errors on reload)
 */
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'lumen-tryon-image',
      title: '⚡ Try on these sunglasses with Lumen AR',
      contexts: ['image'],
    }, () => {
      if (chrome.runtime?.lastError) { /* ignore */ }
    });
  });
});

/**
 * Handles Opening the Try-On Web App
 */
async function launchTryOnApp(payload: {
  frame: string;
  title?: string;
  brand?: string;
  price?: number;
  domain?: string;
}) {
  const settings = await getSettings();
  const baseAppUrl = settings.appUrl || 'http://localhost:3000';

  // Save to recently tried history
  await addFrameToHistory({
    id: `hist-${Date.now()}`,
    imageUrl: payload.frame,
    title: payload.title || 'Online Sunglasses',
    brand: payload.brand || 'Web Store',
    domain: payload.domain || 'online',
  });

  // Construct target URL with parameters
  const params = new URLSearchParams();
  params.set('frame', payload.frame);
  if (payload.title) params.set('title', payload.title);
  if (payload.brand) params.set('brand', payload.brand);
  if (payload.price) params.set('price', String(payload.price));
  params.set('mode', settings.preferredMode || 'webcam');

  const appUrl = new URL(baseAppUrl);
  appUrl.hash = `try-on?${params.toString()}`;
  const targetUrl = appUrl.href;

  // Find existing try-on tab or open a new one
  const tabs = await chrome.tabs.query({});
  const existingTab = tabs.find((t) => {
    if (!t.url) return false;
    try {
      const candidate = new URL(t.url);
      return candidate.origin === appUrl.origin &&
        candidate.pathname.replace(/\/$/, '') === appUrl.pathname.replace(/\/$/, '');
    } catch { return false; }
  });

  if (existingTab && existingTab.id) {
    await chrome.tabs.update(existingTab.id, { url: targetUrl, active: true });
    if (existingTab.windowId) {
      await chrome.windows.update(existingTab.windowId, { focused: true });
    }
  } else {
    await chrome.tabs.create({ url: targetUrl, active: true });
  }
}

/**
 * Context Menu Click Handler
 */
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'lumen-tryon-image' && info.srcUrl) {
    if (tab?.id) {
      chrome.tabs.sendMessage(
        tab.id,
        {
          type: 'SHOW_INPAGE_MIRROR',
          payload: {
            frame: info.srcUrl,
            title: 'Online Sunglasses',
            brand: 'Web Store',
          },
        },
        () => {
          if (chrome.runtime.lastError) {
            launchTryOnApp({
              frame: info.srcUrl!,
              title: 'Online Sunglasses',
              brand: 'Web Store',
            });
          }
        }
      );
    } else {
      launchTryOnApp({
        frame: info.srcUrl,
        title: 'Online Sunglasses',
        brand: 'Web Store',
      });
    }
  }
});

/**
 * Message Handler
 */
chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  if (message.type === 'FETCH_IMAGE_DATA_URL' && message.payload?.url) {
    let imageUrl: URL;
    try {
      imageUrl = new URL(message.payload.url);
      if (!['http:', 'https:'].includes(imageUrl.protocol) || imageUrl.username || imageUrl.password) {
        throw new Error('Only public HTTP(S) product image URLs are supported.');
      }
    } catch (error) {
      sendResponse({ success: false, error: error instanceof Error ? error.message : 'Invalid product image URL.' });
      return false;
    }
    fetch(imageUrl.href, { signal: AbortSignal.timeout(10000), redirect: 'follow' })
      .then(async (res) => {
        const finalUrl = new URL(res.url);
        if (!['http:', 'https:'].includes(finalUrl.protocol) || finalUrl.username || finalUrl.password) {
          throw new Error('The product image redirect used an unsupported URL.');
        }
        const contentType = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
        const isGenericStream = contentType === 'application/octet-stream' || contentType === 'binary/octet-stream' || !contentType;
        if (!res.ok || (!contentType.startsWith('image/') && !isGenericStream)) {
          throw new Error(`Product image unavailable (${res.status}; ${contentType || 'unknown type'}).`);
        }
        const declaredLength = Number(res.headers.get('content-length') || 0);
        if (declaredLength > 16 * 1024 * 1024) throw new Error('Product image exceeds the 16 MB processing limit.');
        const buffer = await res.arrayBuffer();
        if (buffer.byteLength > 16 * 1024 * 1024) throw new Error('Product image exceeds the 16 MB processing limit.');
        const bytes = new Uint8Array(buffer);
        let mime = contentType.startsWith('image/') ? contentType : 'image/png';
        if (!contentType.startsWith('image/')) {
          if (bytes[0] === 0xff && bytes[1] === 0xd8) mime = 'image/jpeg';
          else if (bytes[0] === 0x89 && bytes[1] === 0x50) mime = 'image/png';
          else if (bytes[0] === 0x52 && bytes[1] === 0x49) mime = 'image/webp';
          else if (bytes[0] === 0x47 && bytes[1] === 0x49) mime = 'image/gif';
          else if (/\.jpe?g(\?|$)/i.test(finalUrl.pathname)) mime = 'image/jpeg';
          else if (/\.webp(\?|$)/i.test(finalUrl.pathname)) mime = 'image/webp';
          else if (/\.svg(\?|$)/i.test(finalUrl.pathname)) mime = 'image/svg+xml';
        }
        const chunkSize = 16384;
        const chunks: string[] = [];
        for (let i = 0; i < bytes.length; i += chunkSize) {
          chunks.push(String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize))));
        }
        const base64 = btoa(chunks.join(''));
        sendResponse({ success: true, dataUrl: `data:${mime};base64,${base64}` });
      })
      .catch((err) => {
        sendResponse({ success: false, error: String(err) });
      });
    return true; // Keep async channel open
  }

  if (message.type === 'OPEN_TRYON' && message.payload?.frame) {
    launchTryOnApp(message.payload).then(() => {
      sendResponse({ success: true });
    }).catch((error) => {
      sendResponse({ success: false, error: String(error) });
    });
    return true; // Keep message channel open for async response
  }

  if (message.type === 'CHECK_STATUS') {
    sendResponse({ active: true });
    return false;
  }
});
