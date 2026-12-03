const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { buildSync } = require('esbuild');

// Exercise the production extractor in a real DOM, including the browser's
// picture/currentSrc selection. Network images are local deterministic fixtures.
(async () => {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (/^https?:/.test(request.url())) {
        void request.respond({ status: 200, contentType: 'image/svg+xml',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="black"/></svg>' });
      } else void request.continue();
    });
    await page.setContent('<base href="https://shop.example/products/frame"><main id="fixture"></main>');
    for (const [file, globalName] of [
      ['extension/src/utils/imageExtractor.ts', 'Extractor'],
      ['extension/src/content/inPageMirror.ts', 'MirrorTest'],
    ]) await page.addScriptTag({ content: buildSync({ entryPoints: [file], bundle: true, write: false,
      format: 'iife', globalName }).outputFiles[0].text });

    const extraction = await page.evaluate(async () => {
      const fixture = document.querySelector('#fixture');
      const rows = [];
      const check = (condition, message) => { if (!condition) throw new Error(message); };
      const urls = async (html, { decode = false } = {}) => {
        fixture.innerHTML = html;
        const image = fixture.querySelector('[data-test]') || fixture.querySelector('img');
        if (decode) await image.decode();
        return { candidates: Extractor.extractImageCandidates(image), current: image.currentSrc };
      };
      const record = (name, result) => rows.push({ name, ...result });

      let result = await urls('<img src="/frame-thumb.jpg" data-src="/frame-lazy.jpg" srcset="/frame-320.jpg 320w, /frame-1600.jpg 1600w, /frame-640.jpg 640w">');
      check(result.candidates[0] === 'https://shop.example/frame-1600.jpg', 'Lazy thumbnail displaced high-resolution srcset');
      check(result.candidates.includes('https://shop.example/frame-thumb.jpg'), 'Original src fallback missing');
      record('srcset outranks lazy thumbnail', result);

      result = await urls('<img src="/normal.jpg" data-srcset="/one.jpg 1x, /three.jpg 3x, /two.jpg 2x">');
      check(result.candidates[0].endsWith('/three.jpg'), 'Density descriptors were not ranked');
      record('lazy srcset density', result);

      result = await urls('<img src="/thumb.jpg" data-zoom-image="/optical-original.jpg" srcset="/responsive.jpg 1600w">');
      check(result.candidates[0].endsWith('/optical-original.jpg'), 'Explicit original image was not retained');
      record('zoom source', result);

      result = await urls(`<img src="/thumb.jpg" data-a-dynamic-image='{"https://shop.example/medium.jpg":[800,600],"https://shop.example/original.jpg":[1600,1200],"javascript:invalid":[2000,2000],"https://shop.example/bad.jpg":[-1,2]}'>`);
      check(result.candidates[0].endsWith('/original.jpg'), 'Dynamic sources did not rank by pixel area');
      check(!result.candidates.some(url => url.includes('invalid') || url.includes('bad.jpg')), 'Invalid dynamic entries leaked');
      record('dynamic sources and dimensions', result);

      result = await urls(`<picture>
        <source media="(min-width: 1000px)" srcset="/different-desktop-angle.jpg 2000w">
        <source type="image/not-a-real-format" srcset="/unsupported.jpg 4000w">
        <source media="(max-width: 999px)" sizes="320px" srcset="/active-320.jpg 320w, /active-1280.jpg 1280w">
        <img src="/fallback-different-angle.jpg" data-src="/lazy-different-angle.jpg" width="320">
      </picture>`, { decode: true });
      check(result.current.includes('/active-'), 'Browser did not select the intended active picture source');
      check(result.candidates[0].endsWith('/active-1280.jpg'), 'Active art-direction high resolution was not selected');
      check(result.candidates.every(url => url.includes('/active-')), 'Inactive picture source or fallback art direction leaked');
      check(result.candidates.includes(result.current), 'Displayed picture source fallback missing');
      record('picture active media and supported type', result);

      result = await urls('<section><a href="/original-full.jpg"><img data-test src="/thumb.jpg"></a><img src="/other-product.jpg" data-zoom-image="/other-product-full.jpg"></section>');
      check(result.candidates[0].endsWith('/original-full.jpg'), 'Enclosing direct full-size link missed');
      check(!result.candidates.some(url => url.includes('other-product')), 'Neighbouring product image was selected');
      record('same-image direct link only', result);

      result = await urls('<a href="/imgres?imgurl=https%3A%2F%2Fcdn.example%2Fframe.jpg%3Fsig%3Da%252Fb%252Bc%26width%3D1800"><img src="/preview.jpg"></a>');
      check(result.candidates[0] === 'https://cdn.example/frame.jpg?sig=a%2Fb%2Bc&width=1800', 'imgurl link decoding changed the signed source');
      record('linked image search source', result);

      result = await urls('<img src="https://cdn.shopify.com/frame_small.jpg?sig=A%2FB%2BC&amp;width=240" srcset="https://cdn.example/asset,version.jpg?Signature=x%2Fy%2Bz 1800w">');
      check(result.candidates[0] === 'https://cdn.example/asset,version.jpg?Signature=x%2Fy%2Bz', 'Comma/signed srcset URL changed');
      check(result.candidates.includes('https://cdn.shopify.com/frame_small.jpg?sig=A%2FB%2BC&width=240'), 'Signed fallback changed');
      check(!result.candidates.some(url => url.includes('_master')), 'Signed Shopify URL was rewritten');
      record('signed URLs and commas preserved', result);

      const data = 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E';
      check(Extractor.extractHighestResFromSrcset(`${data} 2x, /small.jpg 1x`) === data, 'Data URL comma split into fake candidates');
      result = await urls(`<img src="${data}">`);
      check(result.candidates.length === 1 && result.candidates[0] === data, 'Embedded image source changed');
      record('data URL parsing', result);

      result = await urls('<img src="/valid.jpg" data-zoom="javascript:alert(1)" data-original="data:text/html,hello" data-full="file:///C:/secret.png" data-src="ftp://example.com/image.jpg" data-lazy-src="https://user:secret@example.com/image.jpg" srcset="javascript:evil 2x, /safe.jpg 1x">');
      check(result.candidates.every(url => /^https:\/\/shop\.example\//.test(url)), 'Unsafe scheme or embedded credentials passed extraction');
      record('unsafe sources rejected', result);

      for (const [source, upgraded] of [
        ['https://cdn.shopify.com/frame_small.jpg', 'https://cdn.shopify.com/frame_master.jpg'],
        ['https://m.media-amazon.com/images/I/frame._AC_SX300_.jpg', 'https://m.media-amazon.com/images/I/frame.jpg'],
      ]) {
        result = await urls(`<img src="${source}">`);
        check(result.candidates[0] === upgraded && result.candidates.includes(source), 'Legacy upgrade lost original fallback');
        record('legacy CDN upgrade with fallback', result);
      }

      result = await urls('<img src="/displayed.jpg" srcset="/a.jpg 2000w, /b.jpg 1800w, /c.jpg 1600w, /d.jpg 1400w, /e.jpg 1200w, /f.jpg 1000w, /g.jpg 800w">');
      check(result.candidates.length <= 6 && result.candidates.includes('https://shop.example/displayed.jpg'), 'Bounded retry list dropped original source');
      record('bounded candidates retain original', result);

      result = await urls('<img src="/valid.jpg" data-a-dynamic-image="broken{json">');
      check(result.candidates.includes('https://shop.example/valid.jpg'), 'Malformed vendor attribute prevented fallback');
      record('malformed vendor metadata', result);

      result = await urls('<div data-test style="background-image:url(https://cdn.example/frame.webp)"></div>');
      check(result.candidates[0] === 'https://cdn.example/frame.webp', 'CSS background extraction failed');
      record('single background image', result);

      const blob = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/svg+xml' }));
      result = await urls(`<img src="${blob}">`);
      check(result.candidates[0] === blob, 'Page-owned blob source lost');
      record('blob source', result);
      URL.revokeObjectURL(blob);
      return rows;
    });
    console.table(extraction.map(row => ({ scenario: row.name, candidates: row.candidates.length })));
    assert.equal(extraction.length, 16);

    const acquisition = await page.evaluate(async () => {
      const mirror = MirrorTest.inPageMirror;
      const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 64;
      const validData = canvas.toDataURL('image/png');
      let requests = [], prepared = [], models = 0, clears = 0;
      let proxy = (_message, callback) => callback({ success: true, dataUrl: validData });
      window.chrome = { runtime: { id: 'test-extension', sendMessage: (message, callback) => {
        requests.push(message.payload.url); proxy(message, callback);
      } } };
      mirror.setStatus = () => {};
      mirror.landmarks.clearModel = () => { clears++; };
      mirror.landmarks.setImageModel = async () => { models++; return { success: true }; };
      mirror.prepareFrame = image => {
        prepared.push({ src: image.src, width: image.naturalWidth, height: image.naturalHeight });
        return { canvas, geometry: { bridge: { x: 64, y: 32 }, opticalPupilY: 32, frontWidth: 128, lensSpan: 60, roll: 0 } };
      };
      const rows = [];
      const check = (condition, message) => { if (!condition) throw new Error(message); };
      const reset = () => { requests = []; prepared = []; models = 0; clears = 0; };
      const record = name => rows.push({ name, attempts: requests.length, preparations: prepared.length, modelLoads: models });

      reset();
      proxy = (message, callback) => callback(message.payload.url.includes('high') ? { success: false, error: 'HTTP 403' } : { success: true, dataUrl: validData });
      await mirror.loadAndProcessFrame('https://cdn.example/high.jpg', ['https://cdn.example/displayed.jpg']);
      check(requests.join(',') === 'https://cdn.example/high.jpg,https://cdn.example/displayed.jpg', 'HTTP failure did not fall back to displayed image');
      check(prepared.length === 1 && prepared[0].width === 128 && models === 1, 'Acquisition fallback caused duplicate inference or wrong pixels');
      record('proxy denial falls back once');

      reset();
      proxy = (message, callback) => callback({ success: true, dataUrl: message.payload.url.includes('high') ? 'data:image/png;base64,invalid' : validData });
      await mirror.loadAndProcessFrame('https://cdn.example/high.jpg', ['https://cdn.example/displayed.jpg']);
      check(requests.length === 2 && prepared.length === 1 && models === 1, 'Decode failure did not fall back before inference');
      record('corrupt image decode fallback');

      reset();
      await mirror.loadAndProcessFrame(validData, ['https://cdn.example/unneeded.jpg']);
      check(requests.length === 0 && prepared.length === 1 && models === 1, 'Data URL unnecessarily proxied or retried');
      record('embedded image bypasses proxy');

      reset();
      const blob = URL.createObjectURL(await new Promise(resolve => canvas.toBlob(resolve)));
      try { await mirror.loadAndProcessFrame(blob, ['https://cdn.example/unneeded.jpg']); }
      finally { URL.revokeObjectURL(blob); }
      check(requests.length === 0 && prepared.length === 1, 'Page-owned blob was sent to extension proxy');
      record('blob decodes in owning page');

      reset();
      proxy = (_message, callback) => callback({ success: true, dataUrl: validData });
      mirror.landmarks.setImageModel = async () => { models++; return { success: false, error: 'segmentation failed' }; };
      let inferenceError = '';
      try { await mirror.loadAndProcessFrame('https://cdn.example/high.jpg', ['https://cdn.example/displayed.jpg']); }
      catch (error) { inferenceError = error.message; }
      check(inferenceError.includes('segmentation failed') && requests.length === 1 && models === 1, 'Inference failure incorrectly retried all image sources');
      record('inference failure never reruns on thumbnails');
      mirror.landmarks.setImageModel = async () => { models++; return { success: true }; };

      reset();
      proxy = (_message, callback) => callback({ success: false, error: 'HTTP 404' });
      let fetchError = '';
      try { await mirror.loadAndProcessFrame('https://cdn.example/high.jpg', ['https://cdn.example/high.jpg', 'https://cdn.example/displayed.jpg']); }
      catch (error) { fetchError = error.message; }
      check(fetchError === 'HTTP 404' && requests.length === 2 && models === 0 && prepared.length === 0, 'Failed source deduplication or terminal error handling');
      record('unavailable sources deduplicated and reported');

      reset();
      let releaseOld;
      proxy = (message, callback) => {
        if (message.payload.url.includes('old')) releaseOld = callback;
        else callback({ success: true, dataUrl: validData });
      };
      const old = mirror.loadAndProcessFrame('https://cdn.example/old.jpg', ['https://cdn.example/old-thumb.jpg']);
      await mirror.loadAndProcessFrame('https://cdn.example/new.jpg');
      releaseOld({ success: true, dataUrl: validData });
      await old;
      check(prepared.length === 1 && models === 1 && !requests.some(url => url.includes('old-thumb')), 'Superseded selection overwrote current frame');
      record('stale acquisition cancelled');
      return rows;
    });
    console.table(acquisition);
    assert.equal(acquisition.length, 7);
    console.log(`PASS: ${extraction.length} real-DOM source scenarios and ${acquisition.length} production-loader acquisition scenarios`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
