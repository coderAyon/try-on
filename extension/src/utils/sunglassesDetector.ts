import { extractImageCandidates, extractProductContext } from './imageExtractor';

export interface DetectionResult {
  isSunglasses: boolean;
  confidence: number;
  reason: string;
  highResUrl: string;
  imageCandidates?: string[];
  title: string;
  brand: string;
  price?: number;
}

const SUNGLASS_KEYWORDS = [
  'sunglass',
  'sunglasses',
  'shades',
  'eyewear',
  'eyeglasses',
  'aviator',
  'wayfarer',
  'polarized',
  'lens',
  'optical',
  'sun glasses',
  'spectacles',
  'cat-eye',
  'browline',
  'tinted lens',
  'eyeglass frame',
  'frame',
  'goggles',
  'specs',
  'sunnies',
  'ray-ban',
  'rayban',
  'oakley',
  'prada',
  'gucci',
  'versace',
  'persol',
  'carrera',
  'dior',
  'polaroid',
  'uv400',
];

const DOM_NEGATIVE_TOKENS = [
  'logo',
  'icon',
  'avatar',
  'spinner',
  'rating',
  'payment',
  'flag',
  'sprite',
  'nav',
  'menu',
  'header',
  'footer',
  'advertisement',
];

const URL_NEGATIVE_TOKENS = [
  'favicon',
  'sprite',
  'spinner',
  'payment-icon',
  'site-logo',
  'brand-logo',
];

/**
 * Lightweight browser-side detector for sunglasses images.
 * Determines whether an element displays sunglasses and rejects logos, banners, or unrelated items.
 */
export function detectSunglassesImage(element: HTMLElement): DetectionResult {
  const rect = element.getBoundingClientRect();
  const width = rect.width || (element instanceof HTMLImageElement ? element.naturalWidth : 0);
  const height = rect.height || (element instanceof HTMLImageElement ? element.naturalHeight : 0);

  // 1. Size Constraints: include common small product thumbnails while still
  // excluding tiny UI icons. A portrait lifestyle photo can still show glasses.
  if (width < 80 || height < 48 || width * height < 6000) {
    return {
      isSunglasses: false,
      confidence: 0,
      reason: 'Image dimensions too small',
      highResUrl: '',
      title: '',
      brand: '',
    };
  }

  // 2. Reject only extreme banner/strip shapes. Product and lifestyle images
  // are often portrait, square, or angled, so a narrow front-view ratio gate
  // hides valid eyewear images before their surrounding text can be considered.
  const aspect = width / height;
  if (aspect < 0.45 || aspect > 8) {
    return {
      isSunglasses: false,
      confidence: 0,
      reason: 'Aspect ratio incompatible with eyewear',
      highResUrl: '',
      title: '',
      brand: '',
    };
  }

  // 3. Negative Filter: Reject site logos, icons, banners, navigation graphics
  const imageCandidates = extractImageCandidates(element);
  const url = imageCandidates[0];
  if (!url) {
    return {
      isSunglasses: false,
      confidence: 0,
      reason: 'No valid image URL found',
      highResUrl: '',
      title: '',
      brand: '',
    };
  }

  const domSignature = `${element.className} ${element.id} ${element.getAttribute('aria-label') || ''}`.toLowerCase();
  for (const token of DOM_NEGATIVE_TOKENS) {
    if (domSignature.includes(token)) {
      return {
        isSunglasses: false,
        confidence: 0,
        reason: `Filtered by negative token: ${token}`,
        highResUrl: '',
        title: '',
        brand: '',
      };
    }
  }

  let urlPath = url.toLowerCase();
  try { urlPath = new URL(url).pathname.toLowerCase(); } catch { /* ignore */ }
  for (const token of URL_NEGATIVE_TOKENS) {
    if (urlPath.includes(token)) {
      return {
        isSunglasses: false,
        confidence: 0,
        reason: `Filtered by negative URL token: ${token}`,
        highResUrl: '',
        title: '',
        brand: '',
      };
    }
  }

  // 4. Positive Signals Analysis
  const { title, brand, price } = extractProductContext(element);
  const searchableText = `${title} ${brand} ${element.getAttribute('alt') || ''} ${document.title} ${window.location.pathname}`.toLowerCase();

  let score = 0;

  // Keyword matches
  for (const keyword of SUNGLASS_KEYWORDS) {
    if (searchableText.includes(keyword)) {
      score += 0.35;
    }
  }

  // Page URL or domain specificity (e.g. ray-ban.com, sunglasshut.com)
  const host = window.location.hostname.toLowerCase();
  if (
    host.includes('sunglass') ||
    host.includes('ray-ban') ||
    host.includes('oakley') ||
    host.includes('eyewear') ||
    host.includes('glasses')
  ) {
    score += 0.45;
  }

  // E-commerce product wrapper proximity
  const isInsideProductContainer = !!element.closest(
    '[data-asin], .product-card, .product-item, .pdp-image, .gallery, [data-component-type="s-product-image"]'
  );
  if (isInsideProductContainer) {
    score += 0.25;
  }

  // Canonical sunglasses aspect ratio bonus (typical front shot: 1.8 - 2.8)
  if (aspect >= 1.6 && aspect <= 3.2) {
    score += 0.15;
  }

  // Decision threshold
  const isSunglasses = score >= 0.35;

  return {
    isSunglasses,
    confidence: Math.min(1.0, score),
    reason: isSunglasses ? 'Sunglasses image identified' : 'Insufficient sunglasses signals',
    highResUrl: url,
    imageCandidates,
    title,
    brand,
    price,
  };
}
