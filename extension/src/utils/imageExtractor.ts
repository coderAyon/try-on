/**
 * Robust Image Extraction System for E-Commerce and General Webpages
 * Extracts maximum resolution product image URLs from:
 * - img tags
 * - srcset (picks largest resolution)
 * - data-src / lazy-loaded attributes
 * - Amazon dynamic JSON image attributes (data-a-dynamic-image)
 * - background-image CSS
 * - picture and source tags
 */

export interface ExtractedImageMetadata {
  url: string;
  alt: string;
  title: string;
  brand: string;
  price?: number;
  width: number;
  height: number;
}

const COMMON_SUNGLASS_BRANDS = [
  'Ray-Ban',
  'Oakley',
  'Prada',
  'Gucci',
  'Tom Ford',
  'Persol',
  'Maui Jim',
  'Versace',
  'Burberry',
  'Carrera',
  'Saint Laurent',
  'Oliver Peoples',
  'Dior',
  'Chanel',
  'Balenciaga',
  'Gentle Monster',
  'Hawkers',
  'Quay',
  'Warby Parker',
  'Costa Del Mar',
  'Polaroid',
];

/**
 * Parses srcset string and extracts URL with the highest resolution width/density
 */
export function extractHighestResFromSrcset(srcset: string): string | null {
  return parseSrcset(srcset)[0]?.url || null;
}

function parseSrcset(srcset: string): { url: string; size: number }[] {
  const candidates: { url: string; size: number }[] = [];
  // URLs in srcset may contain commas (data URLs, signed CDN paths). Only a
  // trailing comma or the comma following a descriptor ends a candidate.
  const pattern = /[^\s,][^\s]*/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(srcset || ''))) {
    const token = match[0];
    if (token.endsWith(',')) {
      candidates.push({ url: token.replace(/,+$/, ''), size: 1 });
      continue;
    }
    const tail = srcset.slice(pattern.lastIndex);
    const descriptor = /^\s+(\d+(?:\.\d+)?)(w|x)(?:\s*,|\s*$)/.exec(tail);
    if (descriptor) {
      candidates.push({ url: token, size: Number(descriptor[1]) * (descriptor[2] === 'x' ? 1000 : 1) });
      pattern.lastIndex += descriptor[0].length;
    } else {
      // No descriptor is equivalent to 1x. Reject malformed descriptors.
      const end = /^\s*(?:,|$)/.exec(tail);
      if (end) { candidates.push({ url: token, size: 1 }); pattern.lastIndex += end[0].length; }
      else { const comma = srcset.indexOf(',', pattern.lastIndex); pattern.lastIndex = comma < 0 ? srcset.length : comma + 1; }
    }
  }
  return candidates.filter(c => c.size > 0).sort((a, b) => b.size - a.size);
}

/**
 * Upgrades thumbnail URL strings to high-resolution variants for Shopify, Amazon, etc.
 */
function upgradeImageUrlResolution(rawUrl: string): string {
  const url = new URL(rawUrl);
  // Rewriting signed URLs invalidates authentication. Keep query-bearing URLs
  // verbatim; explicit srcset and zoom URLs provide the reliable alternatives.
  if (url.search || !/^https?:$/.test(url.protocol)) return rawUrl;
  if (url.hostname === 'cdn.shopify.com') {
    url.pathname = url.pathname.replace(/_(small|medium|compact|grande|\d+x\d+)\.(jpg|jpeg|png|webp)$/i, '_master.$2');
  } else if (/(^|\.)(media-amazon|images-amazon)\.com$/.test(url.hostname)) {
    url.pathname = url.pathname.replace(/\._[A-Z0-9,_]+_\./, '.');
  }
  return url.href;
}

/**
 * Extracts high-res product image URL from any HTML Element
 */
export function extractHighResImageUrl(element: HTMLElement): string {
  return extractImageCandidates(element)[0] || '';
}

/** High-resolution sources belonging to this image, with the displayed image
 * retained as a fallback. Never search neighbouring cards or gallery slides. */
export function extractImageCandidates(element: HTMLElement): string[] {
  const urls: string[] = [];
  const resolve = (raw: string | null | undefined): string => {
    if (!raw?.trim()) return '';
    try {
      const url = new URL(raw, element.ownerDocument.baseURI);
      if (url.username || url.password) return '';
      return /^(https?:|blob:)$/.test(url.protocol) || /^data:image\//i.test(url.href) ? url.href : '';
    } catch { return ''; }
  };
  const add = (raw: string | null | undefined, upgrade = true) => {
    const url = resolve(raw);
    if (!url) return;
    for (const candidate of upgrade ? [upgradeImageUrlResolution(url), url] : [url]) {
      if (!urls.includes(candidate)) urls.push(candidate);
    }
  };
  try {
    const dynamic = JSON.parse(element.getAttribute('data-a-dynamic-image') || '{}');
    Object.entries(dynamic).map(([url, dims]) => ({ url, dims }))
      .filter((entry): entry is { url: string; dims: number[] } => Array.isArray(entry.dims) && entry.dims.length >= 2 && entry.dims.every(n => Number.isFinite(n) && n > 0))
      .sort((a, b) => b.dims[0] * b.dims[1] - a.dims[0] * a.dims[1])
      .forEach(entry => add(entry.url));
  } catch { /* Not every site's data attribute contains JSON. */ }

  for (const attr of [
    'data-high-res-src',
    'data-zoom-image',
    'data-old-hires',
    'data-large-image',
    'data-zoom',
    'data-original',
    'data-full',
    'data-hero-image',
  ]) add(element.getAttribute(attr));

  const anchor = element.closest('a[href]');
  const href = resolve(anchor?.getAttribute('href'));
  if (href) {
    const linked = new URL(href);
    const imageLink = resolve(linked.searchParams.get('imgurl'));
    if (imageLink) add(imageLink);
    else if (/\.(jpe?g|png|webp|avif|gif|svg)$/i.test(linked.pathname) || /^(data:|blob:)$/.test(linked.protocol)) add(href);
  }

  const img = element instanceof HTMLImageElement ? element : null;
  const current = resolve(img?.currentSrc);
  // Let the browser's currentSrc select the active <picture> source. Another
  // source can be a different angle/product, not simply a larger copy.
  const picture = element.parentElement?.tagName === 'PICTURE' ? element.parentElement : null;
  const activeSource = current ? Array.from(picture?.querySelectorAll('source') || []).find(source =>
    parseSrcset(source.getAttribute('srcset') || '').some(c => resolve(c.url) === current)) : undefined;
  const responsive = activeSource || element;
  parseSrcset(responsive.getAttribute('srcset') || responsive.getAttribute('data-srcset') || '').forEach(c => add(c.url));
  if (!activeSource) {
    add(element.getAttribute('data-src'));
    add(element.getAttribute('data-lazy-src'));
  }
  add(current);
  if (!activeSource) add(img?.src);
  if (!img) {
    const bg = window.getComputedStyle(element).backgroundImage;
    const match = /^url\(['"]?(.*?)['"]?\)$/.exec(bg);
    if (match) add(match[1]);
  }
  // Bound retries while always retaining the actually displayed source.
  const displayed = current || resolve(img?.src);
  const result = urls.slice(0, 5);
  if (displayed && !result.includes(displayed)) result.push(displayed);
  return result;
}

/**
 * Extracts product title and brand from surrounding DOM context
 */
export function extractProductContext(element: HTMLElement): {
  title: string;
  brand: string;
  price?: number;
} {
  let title = '';
  let brand = '';
  let price: number | undefined;

  // 1. Inspect img alt and title
  if (element instanceof HTMLImageElement) {
    title = (element.alt || element.title || '').trim();
  }

  // 2. Traverse up to 5 ancestor container levels to find product card info
  let current: HTMLElement | null = element.parentElement;
  let depth = 0;

  while (current && depth < 6) {
    // Title from heading or product name selector
    if (!title || title.length < 5) {
      const titleElem = current.querySelector(
        'h1, h2, h3, .product-title, .product-name, [data-component-type="s-product-image"] + div h2, .pdp-title, [itemprop="name"]'
      );
      if (titleElem && titleElem.textContent) {
        title = titleElem.textContent.trim();
      }
    }

    // Price
    if (!price) {
      const priceElem = current.querySelector(
        '.price, .product-price, .a-price .a-offscreen, [data-test="product-price"], [itemprop="price"]'
      );
      if (priceElem && priceElem.textContent) {
        const cleaned = priceElem.textContent.replace(/[^0-9.]/g, '');
        const parsed = parseFloat(cleaned);
        if (parsed > 0) price = parsed;
      }
    }

    // Brand from container attribute or text
    if (!brand) {
      const brandElem = current.querySelector('.brand, .product-brand, [itemprop="brand"]');
      if (brandElem && brandElem.textContent) {
        brand = brandElem.textContent.trim();
      }
    }

    current = current.parentElement;
    depth++;
  }

  // 3. Fallback title from page title
  if (!title || title.length < 4) {
    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
    title = ogTitle || document.title || 'Sunglasses Frame';
  }

  // 4. Identify brand from known list if not found
  if (!brand) {
    const combinedText = `${title} ${window.location.hostname}`.toLowerCase();
    for (const b of COMMON_SUNGLASS_BRANDS) {
      if (combinedText.includes(b.toLowerCase())) {
        brand = b;
        break;
      }
    }
  }

  if (!brand) {
    const host = window.location.hostname.replace(/^www\./, '').split('.')[0];
    brand = host.charAt(0).toUpperCase() + host.slice(1);
  }

  return { title, brand, price };
}
