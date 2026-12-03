import { detectSunglassesImage } from '../utils/sunglassesDetector';
import { extractImageCandidates, extractProductContext } from '../utils/imageExtractor';
import { getSettings } from '../utils/storage';
import { ExtensionSettings } from '../types';
import { inPageMirror } from './inPageMirror';

let currentSettings: ExtensionSettings | null = null;
const processedElements = new WeakSet<HTMLElement>();
let activeBadge: HTMLElement | null = null;
let hideBadgeTimeout: number = 0;
let pickerActive = false;
let pickerBanner: HTMLElement | null = null;
let pickerHighlighted: HTMLElement | null = null;

/**
 * Attempts to read pixels directly from an already-loaded DOM image when CORS allows,
 * providing an instant offline fallback if remote fetching is blocked by the host.
 */
function captureElementFallback(element: HTMLElement): string | undefined {
  if (!(element instanceof HTMLImageElement) || !element.complete || !element.naturalWidth || !element.naturalHeight) {
    return undefined;
  }
  try {
    const scale = Math.min(1, 1024 / Math.max(element.naturalWidth, element.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(element.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(element.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(element, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return undefined;
  }
}

async function openMirrorForElement(element: HTMLElement, force = false) {
  const detection = detectSunglassesImage(element);
  let frameUrl = detection.highResUrl;
  let imageCandidates = detection.imageCandidates;
  let title = detection.title;
  let brand = detection.brand;
  let price = detection.price;

  if (!detection.isSunglasses || !frameUrl) {
    if (!force) return false;
    imageCandidates = extractImageCandidates(element);
    frameUrl = imageCandidates[0] || '';
    if (!frameUrl) return false;
    const context = extractProductContext(element);
    title = context.title || 'Selected Sunglasses';
    brand = context.brand || 'Web Image';
    price = context.price;
  }

  const fallbackDataUrl = captureElementFallback(element);
  if (!frameUrl && !fallbackDataUrl) return false;

  console.log('[Lumen Anywhere] Opening in-page mirror for frame:', title || frameUrl);

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({
        type: 'ADD_HISTORY',
        payload: {
          id: `hist-${Date.now()}`,
          frame: frameUrl || fallbackDataUrl,
          imageUrl: frameUrl || fallbackDataUrl,
          title: title || 'Online Sunglasses',
          brand: brand || 'Web Store',
          domain: window.location.hostname,
          timestamp: Date.now(),
        },
      }, () => {
        if (chrome.runtime?.lastError) { /* ignore */ }
      });
    }
  } catch {
    // Extension context was invalidated on reload; safely proceed with in-page mirror
  }

  await inPageMirror.open({
    frame: frameUrl || fallbackDataUrl!,
    imageCandidates: fallbackDataUrl
      ? [...(imageCandidates || []), fallbackDataUrl]
      : imageCandidates,
    title,
    brand,
    price,
    domain: window.location.hostname,
  });
  return true;
}

function findImageTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target.closest('#lumen-floating-mirror, #lumen-floating-tryon-badge, #lumen-picker-banner')) return null;
  if (target instanceof HTMLImageElement) return target;
  const nestedImg = target.querySelector<HTMLImageElement>('img');
  if (nestedImg) {
    const r = nestedImg.getBoundingClientRect();
    if (r.width >= 48 && r.height >= 32) return nestedImg;
  }
  const bgEl = target.closest<HTMLElement>('[style*="background-image"]');
  if (bgEl) return bgEl;
  return null;
}

function stopImagePicker() {
  pickerActive = false;
  if (pickerHighlighted) {
    pickerHighlighted.classList.remove('lumen-picker-highlight');
    pickerHighlighted = null;
  }
  if (pickerBanner) {
    pickerBanner.remove();
    pickerBanner = null;
  }
  document.documentElement.classList.remove('lumen-picker-mode');
}

function startImagePicker() {
  if (pickerActive) return;
  pickerActive = true;
  document.documentElement.classList.add('lumen-picker-mode');
  const banner = document.createElement('div');
  banner.id = 'lumen-picker-banner';
  banner.className = 'lumen-picker-banner';
  banner.innerHTML = `
    <span>🕶️ <strong>Lumen Try-On:</strong> Click any sunglasses image on this page to fit it on your face</span>
    <button type="button" class="lumen-picker-cancel">Cancel (Esc)</button>
  `;
  banner.querySelector('.lumen-picker-cancel')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    stopImagePicker();
  });
  document.body.appendChild(banner);
  pickerBanner = banner;
}

document.addEventListener('mouseover', (e) => {
  if (!pickerActive) return;
  const img = findImageTarget(e.target);
  if (pickerHighlighted && pickerHighlighted !== img) {
    pickerHighlighted.classList.remove('lumen-picker-highlight');
  }
  pickerHighlighted = img;
  if (img) img.classList.add('lumen-picker-highlight');
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pickerActive) {
    stopImagePicker();
  }
}, true);

document.addEventListener('click', (e) => {
  const img = findImageTarget(e.target);
  if (!img) return;
  if (pickerActive) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    stopImagePicker();
    void openMirrorForElement(img, true);
    return;
  }
  if (!currentSettings?.enabled) return;
  if (e.altKey) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    void openMirrorForElement(img, true);
    return;
  }
  // If a detected sunglasses image is not inside a real navigation link, clicking
  // the image directly launches the AR try-on mirror instead of doing nothing.
  const anchor = img.closest('a[href]') as HTMLAnchorElement | null;
  const href = anchor?.getAttribute('href') || '';
  const isNavigationalLink = !!anchor && href !== '' && href !== '#' && !href.startsWith('javascript:');
  if (!isNavigationalLink && detectSunglassesImage(img).isSunglasses) {
    e.preventDefault();
    e.stopPropagation();
    void openMirrorForElement(img, false);
  }
}, true);

/**
 * Creates the floating 'Try This Frame' button DOM element
 */
function createFloatingBadge(): HTMLElement {
  const badge = document.createElement('div');
  badge.className = 'lumen-tryon-badge';
  badge.id = 'lumen-floating-tryon-badge';
  badge.innerHTML = `
    <span class="lumen-icon">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="6" cy="14" r="4"></circle>
        <circle cx="18" cy="14" r="4"></circle>
        <path d="M14 14h-4"></path>
        <path d="M2 14l3-6h14l3 6"></path>
      </svg>
    </span>
    <span class="lumen-text">Try This Frame</span>
    <span class="lumen-sparkle">✦</span>
  `;

  badge.addEventListener('mouseenter', () => {
    window.clearTimeout(hideBadgeTimeout);
    badge.classList.add('lumen-visible');
  });

  badge.addEventListener('mouseleave', () => {
    hideBadgeTimeout = window.setTimeout(() => {
      badge.classList.remove('lumen-visible');
    }, 250);
  });

  document.body.appendChild(badge);
  return badge;
}

/**
 * Positions the floating badge near the target sunglasses image
 */
function positionBadge(badge: HTMLElement, target: HTMLElement) {
  const rect = target.getBoundingClientRect();
  const scrollX = window.scrollX || document.documentElement.scrollLeft;
  const scrollY = window.scrollY || document.documentElement.scrollTop;

  // Position at top-right corner with 12px margin
  const top = rect.top + scrollY + 12;
  const left = rect.right + scrollX - 160;

  badge.style.top = `${Math.max(8, top)}px`;
  badge.style.left = `${Math.max(8, left)}px`;
}

/**
 * Attaches hover listeners to a verified sunglasses element
 */
function attachHoverTrigger(element: HTMLElement) {
  const badge = activeBadge || (activeBadge = createFloatingBadge());

  const show = () => {
    if (!currentSettings?.enabled || !currentSettings?.showFloatingBadge) return;
    if (!detectSunglassesImage(element).isSunglasses) return;
    window.clearTimeout(hideBadgeTimeout);
    positionBadge(badge, element);
    badge.classList.add('lumen-visible');

    // Attach click handler: opens in-page video mirror right on the page (no website redirect)
    badge.onclick = async (e) => {
      e.preventDefault();
      e.stopPropagation();

      const textEl = badge.querySelector('.lumen-text');
      try {
        if (textEl) textEl.textContent = 'Fitting Mirror…';
        const opened = await openMirrorForElement(element, false);
        if (!opened) {
          badge.classList.remove('lumen-visible');
          return;
        }
      } catch (err: any) {
        if (!err?.message?.includes?.('Extension context invalidated')) {
          console.warn('[Lumen Anywhere] In-page mirror note:', err);
        }
      } finally {
        setTimeout(() => {
          if (textEl) textEl.textContent = 'Try This Frame';
          badge.classList.remove('lumen-visible');
        }, 1200);
      }
    };
  };

  const hide = () => {
    hideBadgeTimeout = window.setTimeout(() => {
      badge.classList.remove('lumen-visible');
    }, 300);
  };

  element.addEventListener('mouseenter', show);
  element.addEventListener('mouseleave', hide);

  // If inside a parent card/link, attach to parent as well
  const card = element.closest('.product-card, [data-asin], .pdp-image, .image-container');
  if (card && card !== element) {
    card.addEventListener('mouseenter', show);
    card.addEventListener('mouseleave', hide);
  }
}

/**
 * Scans all candidate image elements in the document
 */
function scanPageImages() {
  if (!currentSettings?.enabled) return;

  const images = document.querySelectorAll<HTMLElement>(
    'img, picture img, [data-component-type="s-product-image"] img, .product-image img, .pdp-image img, [style*="background-image"]'
  );

  images.forEach((element) => {
    if (processedElements.has(element)) return;
    processedElements.add(element);

    // Read detection on hover/click: galleries reuse images and replace URLs.
    attachHoverTrigger(element);
  });
}

/**
 * Main initialization
 */
async function init() {
  currentSettings = await getSettings();

  {
    scanPageImages();

    // Debounced mutation observer to scan lazy-loaded elements on scroll
    let debounceTimer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(scanPageImages, 350);
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  // Listen for messages from popup or background
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message.type === 'LUMEN_READY') sendResponse({ ready: true });
      if (message.type === 'SETTINGS_UPDATED') {
        currentSettings = message.payload;
        if (!currentSettings?.enabled && activeBadge) {
          activeBadge.classList.remove('lumen-visible');
        } else if (currentSettings?.enabled) {
          scanPageImages();
        }
      }

      if (message.type === 'SHOW_INPAGE_MIRROR' && message.payload?.frame) {
        inPageMirror.open(message.payload);
      }

      if (message.type === 'START_IMAGE_PICKER') {
        startImagePicker();
        sendResponse({ started: true });
      }
    });
  }
}

// Run on document idle
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
