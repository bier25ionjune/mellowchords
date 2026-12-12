#!/usr/bin/env node
/**
 * Automated E2E & <5s Chordtabs Image Latency Verification Suite for mellowchords
 * Usage: node tests/e2e.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const absPath = path.resolve(ROOT_DIR, safeRel);
      if (!absPath.startsWith(ROOT_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(absPath, (err, data) => {
        if (err) {
          if (!path.extname(safeRel)) {
            fs.readFile(path.resolve(ROOT_DIR, 'index.html'), (err2, html) => {
              if (err2) { res.writeHead(404); res.end('Not found'); return; }
              res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
              res.end(html);
            });
            return;
          }
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(absPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function loadPlaywright() {
  const candidates = ['playwright', 'playwright-core'];
  for (const mod of candidates) {
    try {
      return await import(mod);
    } catch {}
  }
  const require = createRequire(import.meta.url);
  const envPaths = (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean);
  const globalPaths = [
    ...envPaths,
    '/usr/lib/node_modules',
    '/usr/local/lib/node_modules',
    path.join(process.env.HOME || '', '.npm-global/lib/node_modules')
  ];
  for (const base of globalPaths) {
    for (const mod of candidates) {
      const full = path.join(base, mod);
      if (fs.existsSync(full)) {
        return require(full);
      }
    }
  }
  throw new Error('Playwright not found. Install with: npm i -D playwright');
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function waitForLoadedGalleryImg(page, timeoutMs = 8000) {
  return page.waitForFunction(() => {
    const imgs = Array.from(document.querySelectorAll('#gallery img.sheetImg'));
    return imgs.some(im => im.complete && im.naturalWidth > 0 && !im.hidden);
  }, undefined, { timeout: timeoutMs });
}


// ---------------------------------------------------------------------------
// Mocked-Supabase helpers (NEVER touches the real project: every *.supabase.co
// request is intercepted and fulfilled locally).
// ---------------------------------------------------------------------------
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
  'access-control-expose-headers': 'content-range'
};

function fakeSession(email, id) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, email, role: 'authenticated', exp })}.sig`;
  return {
    access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'rt-' + id,
    user: { id, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
  };
}

async function newMockedPage(browser, url, scenario) {
  const ctx = await browser.newContext({ viewport: { width: 400, height: 800 } });
  const page = await ctx.newPage();
  const log = { rest: [], patches: [] };
  const pageErrs = [];
  page.on('pageerror', e => pageErrs.push(String(e)));
  await ctx.route(/\.supabase\.co\//, async route => {
    const req = route.request();
    const u = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const json = (status, body, extra = {}) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
    if (u.pathname.startsWith('/auth/v1/token')) {
      return json(200, fakeSession(scenario.email, scenario.uid));
    }
    if (u.pathname.startsWith('/auth/v1/logout')) return route.fulfill({ status: 204, headers: CORS });
    if (u.pathname.startsWith('/rest/v1/')) {
      const table = u.pathname.replace('/rest/v1/', '');
      log.rest.push(`${req.method()} ${table}`);
      if (table === 'profiles') {
        if (scenario.profilesMissing) {
          return json(404, { code: 'PGRST205', message: "Could not find the table 'public.profiles' in the schema cache" });
        }
        if (req.method() === 'PATCH') {
          const patchBody = req.postDataJSON();
          log.patches.push({ url: u.search, body: patchBody });
          const idParam = u.searchParams.get('id');
          if (idParam && idParam.startsWith('eq.') && Array.isArray(scenario.allProfiles)) {
            const targetId = idParam.slice(3);
            scenario.allProfiles = scenario.allProfiles.map(r => r.id === targetId ? { ...r, ...patchBody } : r);
          }
          return json(200, []);
        }
        const q = u.searchParams;
        const wantObj = (req.headers()['accept'] || '').includes('vnd.pgrst.object');
        if (q.get('id') && q.get('id').startsWith('eq.')) {
          return wantObj ? json(200, scenario.profile) : json(200, [scenario.profile]);
        }
        const sourceRows = scenario.allProfiles || scenario.pendingRows || [];
        const statusParam = q.get('status');
        const rows = statusParam && statusParam.startsWith('eq.')
          ? sourceRows.filter(r => 'eq.' + r.status === statusParam)
          : sourceRows;
        if (req.method() === 'HEAD') {
          return route.fulfill({ status: 200, headers: { ...CORS, 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` } });
        }
        return json(200, rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
      }
      return json(200, []);
    }
    return json(200, {});
  });
  await page.goto(scenario.initialUrl || url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.supabase && typeof initClient === 'function', undefined, { timeout: 15000 });
  await page.waitForSelector('#songbook', { timeout: 5000 });
  return { ctx, page, log, pageErrs };
}

async function uiLogin(page, name) {
  await page.click('#acct');
  await page.waitForSelector('.modal input[type=email]');
  await page.fill('.modal input[type=email]', name);
  await page.fill('.modal input[type=password]', 'secret123');
  await page.locator('.modal button:has-text("เข้าสู่ระบบ")').last().click();
}

async function run() {
  const { server, url } = await startStaticServer();
  let cachedSbJs = '';
  try {
    const r = await fetch('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2');
    if (r.ok) cachedSbJs = await r.text();
  } catch {}
  const pw = await loadPlaywright();
  const launchOpts = {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-crash-reporter',
      '--disable-breakpad',
      '--renderer-process-limit=4'
    ]
  };
  if (fs.existsSync('/usr/bin/google-chrome')) {
    launchOpts.executablePath = '/usr/bin/google-chrome';
  }
  const browser = await pw.chromium.launch(launchOpts);
  const origNewContext = browser.newContext.bind(browser);
  browser.newContext = async (opts = {}) => {
    const c = await origNewContext({ serviceWorkers: 'block', ...opts });
    if (cachedSbJs) {
      await c.route(/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/, route =>
        route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: cachedSbJs })
      );
    }
    await c.route(/fonts\.(googleapis|gstatic)\.com/, route =>
      route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' })
    );
    return c;
  };
  const pageErrors = [];
  const consoleErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

    page.on('pageerror', err => pageErrors.push(String(err)));
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Ignore expected network errors during deliberate offline/abort fallback tests
        if (!text.includes('ERR_FAILED') && !text.includes('ERR_INTERNET_DISCONNECTED') && !text.includes('Failed to load resource')) {
          consoleErrors.push(text);
        }
      }
    });

    console.log(`[E2E] Serving mellowchords at ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#songbook', { timeout: 5000 });

    // -------------------------------------------------------------------------
    // Test 1: Save song via Editor, reload page -> renderSongbook() no crash
    // -------------------------------------------------------------------------
    console.log('[Test 1] Editor save, renderSongbook() reload & favorite toggle...');
    const addBtnCount = await page.locator('#addBtn, [data-nav="editor"]').count();
    assert(addBtnCount === 0, `Expected #addBtn and [data-nav="editor"] to be removed, found ${addBtnCount}`);
    await page.evaluate(() => window.__mellowModules.openEditor(null, ''));
    await page.waitForSelector('#editorView:not([hidden])');
    await page.fill('#fTitle', 'ทดสอบคอร์ดกลางคืน');
    await page.fill('#fArtist', 'Mellow Band');
    await page.fill('#fKey', 'G');
    await page.fill('#fText', '[Intro]\nG   Em   C   D\n\n[Chorus]\nG        Em\nทดสอบเสียงดนตรี\nC        D\nเล่นสดไม่มีสะดุด');
    await page.click('#tabSectionsBtn');
    await page.waitForSelector('#sectionEditorBox:not([hidden])');
    await page.click('#autoExtractSectionsBtn');
    await page.click('#topSaveEditorBtn');
    await page.waitForSelector('#songView:not([hidden])');

    // Reload to trigger startup renderSongbook() with saved songs
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#songbook .item', { timeout: 5000 });
    const savedCount = await page.locator('#songbook .item').count();
    assert(savedCount >= 1, `Expected >= 1 saved song in #songbook, got ${savedCount}`);
    assert(pageErrors.length === 0, `Uncaught page errors after renderSongbook: ${pageErrors.join('; ')}`);
    console.log(`  PASS: renderSongbook() rendered ${savedCount} saved song(s) with 0 pageerrors.`);

    // -------------------------------------------------------------------------
    // Test 2: Key Picker Trigger & Save Button Preserving Sections
    // -------------------------------------------------------------------------
    console.log('[Test 2] #keyPickerTrigger modal & #saveBtn preserving sections...');
    await page.click('#songbook .item .open');
    await page.waitForSelector('#songView:not([hidden])');
    await page.click('#keyPickerTrigger');
    await page.waitForSelector('.keyGrid button', { timeout: 3000 });
    await page.click('.keyGrid button:nth-child(3)'); // Jump to key D
    await page.click('#saveBtn');

    const preservedSectionsCount = await page.evaluate(() => {
      const book = JSON.parse(localStorage.getItem('nightChordbook.v1') || '[]');
      return book[0] && Array.isArray(book[0].sections) ? book[0].sections.length : 0;
    });
    assert(preservedSectionsCount > 0, `Expected sections to be preserved on #saveBtn, got ${preservedSectionsCount}`);
    console.log(`  PASS: #keyPickerTrigger opened modal and #saveBtn preserved ${preservedSectionsCount} section(s).`);

    // -------------------------------------------------------------------------
    // Test 3: Setlist Creation & BPM Playback (updateSetlistQueueBar no crash)
    // -------------------------------------------------------------------------
    console.log('[Test 3] Setlist creation & BPM playback (updateMetroBtnLabel)...');
    await page.evaluate(() => {
      const book = JSON.parse(localStorage.getItem('nightChordbook.v1') || '[]');
      const songId = book[0].id;
      const pls = [{
        id: 'pl-e2e-1',
        name: 'E2E Live Set',
        songIds: [{ id: 'it-1', type: 'song', songId, targetKey: 'A', singer: 'Boy', bpm: 112, cue: '4-beat count in' }],
        updatedAt: Date.now()
      }];
      localStorage.setItem('nightChordbook.playlists', JSON.stringify(pls));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate(() => openPlaylist('pl-e2e-1'));
    await page.waitForSelector('#plView:not([hidden])');
    await page.click('#plPlayAll');
    await page.waitForSelector('#songView:not([hidden])');
    const metroText = await page.locator('#metroBtn').textContent();
    assert(metroText && metroText.includes('112 BPM'), `Expected #metroBtn to show 112 BPM, got "${metroText}"`);
    assert(pageErrors.length === 0, `Uncaught page errors during setlist BPM playback: ${pageErrors.join('; ')}`);
    console.log(`  PASS: Setlist BPM playback updated #metroBtn to "${metroText.trim()}" with 0 errors.`);

    // -------------------------------------------------------------------------
    // Test 4: Live Chordtabs Modern Numeric ID (69998) < 5000ms + Lightbox + Editor
    // -------------------------------------------------------------------------
    console.log('[Test 4] Live Chordtabs modern ID (69998) cold fetch (< 5000ms)...');
    const t0Modern = Date.now();
    await page.evaluate(async () => {
      localStorage.removeItem('nightChordbook.ctImgMap.v1');
      await idbDel('ct-img-69998').catch(() => {});
      const loaded = await loadRealWebChordResult({
        url: 'https://chordtabs.in.th/69998/',
        title: 'ซมซาน',
        artist: 'Loso',
        id: 'web-test-69998'
      }, []);
      openSong(loaded, 0);
    });
    await waitForLoadedGalleryImg(page, 6000);
    const modernMs = Date.now() - t0Modern;
    const modernImgInfo = await page.evaluate(() => {
      const im = document.querySelector('#gallery img.sheetImg');
      return { src: im?.src, w: im?.naturalWidth, h: im?.naturalHeight };
    });
    console.log(`  Modern ID 69998 loaded in ${modernMs}ms (${modernImgInfo.w}x${modernImgInfo.h}, src=${modernImgInfo.src})`);
    assert(modernMs < 5000, `Modern Chordtabs ID 69998 took ${modernMs}ms (must be < 5000ms)`);

    // Verify Lightbox works on URL-backed image
    await page.click('#openImgLightboxBtn');
    const lbVisible = await page.evaluate(() => !document.querySelector('#lightbox').hidden && !!document.querySelector('#lbImg').src);
    assert(lbVisible, 'Lightbox did not open for URL-backed Chordtabs image');
    await page.click('#lbClose');
    console.log('  PASS: Lightbox opened cleanly for URL-backed image.');

    // Verify openEditor() preserves URL-backed image for unsaved web song
    await page.click('#editBtn');
    await page.waitForSelector('#editorView:not([hidden])');
    await page.waitForSelector('#thumbs .thumb img', { timeout: 3000 });
    const edThumbCount = await page.locator('#thumbs .thumb img').count();
    assert(edThumbCount === 1, `Expected openEditor() to preserve 1 URL image, got ${edThumbCount}`);
    console.log('  PASS: openEditor() preserved URL-backed image for unsaved web song.');

    // -------------------------------------------------------------------------
    // Test 5: Live Chordtabs Legacy ID (620 -> c0013003.png) < 5000ms
    // -------------------------------------------------------------------------
    const softFailures = [];
    console.log('[Test 5] Live Chordtabs legacy ID (620, soft-404 on /620.png) cold fetch (< 5000ms)...');
    const jinaLegacyUrl = 'https://r.jina.ai/https://chordtabs.in.th/620/';
    let routedJina = false;
    try {
      let jinaProbeStatus = 0;
      try {
        const probeRes = await fetch(jinaLegacyUrl, {
          headers: { 'X-Engine': 'direct' },
          signal: AbortSignal.timeout(4000)
        });
        jinaProbeStatus = probeRes.status;
      } catch (probeErr) {
        console.log(`  [Test 5] Live r.jina.ai probe error (${probeErr.message}); proceeding live.`);
      }

      if (jinaProbeStatus === 401) {
        console.log(`  [Test 5] Live r.jina.ai probe returned HTTP 401 (cloud VM IP-reputation block); intercepting ONLY ${jinaLegacyUrl} while fetching c0013003.png 100% LIVE.`);
        routedJina = true;
        await page.route(jinaLegacyUrl, route => route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          body: 'Title: ซมซาน - โลโซ\n\n![chord](https://chordtabs.in.th/img/nm/c0013003.png)\n'
        }));
      } else if (jinaProbeStatus === 200) {
        console.log('  [Test 5] Live r.jina.ai probe returned HTTP 200; running Test 5 100% live with zero interception.');
      }

      const t0Legacy = Date.now();
      await page.evaluate(async () => {
        localStorage.removeItem('nightChordbook.ctImgMap.v1');
        await idbDel('ct-img-620').catch(() => {});
        const loaded = await loadRealWebChordResult({
          url: 'https://chordtabs.in.th/620/',
          title: 'ซมซาน (Legacy)',
          artist: 'Loso',
          id: 'web-test-620'
        }, []);
        openSong(loaded, 0);
      });
      await waitForLoadedGalleryImg(page, 6000);
      const legacyMs = Date.now() - t0Legacy;
      const legacyImgInfo = await page.evaluate(() => {
        const im = document.querySelector('#gallery img.sheetImg');
        return { src: im?.src, complete: !!im?.complete, w: im?.naturalWidth || 0, h: im?.naturalHeight || 0 };
      });
      console.log(`  Legacy ID 620 loaded in ${legacyMs}ms (${legacyImgInfo.w}x${legacyImgInfo.h}, complete=${legacyImgInfo.complete}, src=${legacyImgInfo.src})`);
      assert(legacyMs < 5000, `Legacy Chordtabs ID 620 took ${legacyMs}ms (must be < 5000ms)`);
      assert(legacyImgInfo.complete && legacyImgInfo.w > 0, `Expected loaded legacy image (complete && naturalWidth > 0), got complete=${legacyImgInfo.complete}, w=${legacyImgInfo.w}`);
    } catch (err) {
      console.log(`  FAIL [Test 5]: ${err.message}`);
      softFailures.push(`Test 5 (Legacy ID 620): ${err.message}`);
    } finally {
      if (routedJina) {
        await page.unroute(jinaLegacyUrl);
      }
    }

    // -------------------------------------------------------------------------
    // Test 6: Repeat / Cached Open from IndexedDB (< 500ms) & Offline Playback
    // -------------------------------------------------------------------------
    console.log('[Test 6] Repeat/cached IndexedDB open (< 500ms) & offline playback...');
    // Wait up to 7s for background wsrv.nl -> IDB cache of 69998 to complete
    const deadlineIdb = Date.now() + 7000;
    let hasCachedIdb = false;
    while (Date.now() < deadlineIdb) {
      hasCachedIdb = await page.evaluate(async () => !!(await idbGet('ct-img-69998').catch(() => null)));
      if (hasCachedIdb) break;
      await page.waitForTimeout(150);
    }
    assert(hasCachedIdb, 'Expected background cache to store ct-img-69998 in IndexedDB within 7s');

    await context.setOffline(true);
    const t0Offline = Date.now();
    await page.evaluate(async () => {
      const loaded = await loadRealWebChordResult({
        url: 'https://chordtabs.in.th/69998/',
        title: 'ซมซาน (Offline)',
        artist: 'Loso',
        id: 'web-test-69998-offline'
      }, []);
      openSong(loaded, 0);
    });
    await waitForLoadedGalleryImg(page, 2000);
    const offlineMs = Date.now() - t0Offline;
    const offlineImgSrc = await page.evaluate(() => document.querySelector('#gallery img.sheetImg')?.src || '');
    await context.setOffline(false);
    console.log(`  Offline/IDB repeat open loaded in ${offlineMs}ms (src=${offlineImgSrc.slice(0, 40)}...)`);
    assert(offlineMs < 500, `Expected cached/offline open < 500ms, got ${offlineMs}ms`);
    assert(offlineImgSrc.startsWith('blob:'), `Expected blob: URL from IndexedDB, got ${offlineImgSrc}`);

    // -------------------------------------------------------------------------
    // Test 7: Fallback Resilience When Primary Direct URL Is Blocked
    // -------------------------------------------------------------------------
    console.log('[Test 7] Fallback resilience when primary direct URL is aborted...');
    const cdpT7 = await context.newCDPSession(page);
    await cdpT7.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.route('https://chordtabs.in.th/img/nm/69998.png', route => route.abort('failed'));
    const t0Fallback = Date.now();
    await page.evaluate(async () => {
      localStorage.removeItem('nightChordbook.ctImgMap.v1');
      await idbDel('ct-img-69998').catch(() => {});
      const loaded = await loadRealWebChordResult({
        url: 'https://chordtabs.in.th/69998/',
        title: 'Fallback Test 69998',
        artist: 'Loso',
        id: 'web-test-69998-fb'
      }, []);
      openSong(loaded, 0);
    });
    await waitForLoadedGalleryImg(page, 6000);
    const fallbackMs = Date.now() - t0Fallback;
    const fallbackSrc = await page.evaluate(() => document.querySelector('#gallery img.sheetImg')?.src || '');
    await page.unroute('https://chordtabs.in.th/img/nm/69998.png');
    await cdpT7.send('Network.setCacheDisabled', { cacheDisabled: false }).catch(() => {});
    console.log(`  Fallback image loaded in ${fallbackMs}ms via ${fallbackSrc}`);
    assert(fallbackMs < 5000, `Fallback image load took ${fallbackMs}ms (must be < 5000ms)`);
    assert(fallbackSrc.includes('wsrv.nl') || fallbackSrc.includes('weserv.nl'), `Expected proxy fallback URL, got ${fallbackSrc}`);

    // -------------------------------------------------------------------------
    // Test 8: Quick Switcher XSS Escape & Online Search Clear Recovery
    // -------------------------------------------------------------------------
    console.log('[Test 8] Quick Switcher XSS escape & #onlineSearchBtn clear recovery...');
    const xssResult = await page.evaluate(() => {
      window.__xss = undefined;
      activeSetlistContext = {
        plId: 'pl-xss',
        name: 'XSS Test Set',
        index: 0,
        songs: [
          { id: 's-cur', title: 'Current Song', key: 'C', text: 'C G Am F' },
          { id: 's-next', title: 'Next Song', key: 'G', targetKey: '<img src=x onerror="window.__xss=1">', text: 'G D Em C' }
        ]
      };
      openQuickSongSwitcherModal();
      const modalText = document.querySelector('.modal')?.textContent || '';
      const closeBtn = document.querySelector('.modal .box .iconBtn');
      if (closeBtn) closeBtn.click();
      return {
        xssTriggered: window.__xss,
        hasEscapedPayload: modalText.includes('<img src=x'),
        modalClosed: document.querySelector('.modal') === null
      };
    });
    assert(xssResult.xssTriggered === undefined, `XSS payload executed in Quick Switcher! window.__xss=${xssResult.xssTriggered}`);
    assert(xssResult.hasEscapedPayload, 'Expected escaped targetKey payload to render as inert text in Quick Switcher');
    assert(xssResult.modalClosed === true, 'Expected Quick Switcher modal to be closed (document.querySelector(".modal") === null)');

    // Verify #onlineSearchBtn is not stuck disabled when an in-flight search is cleared
    await page.evaluate(() => show('home'));
    await page.waitForSelector('#q');
    await page.fill('#q', 'ซมซาน');
    await page.click('#onlineSearchBtn');
    await page.click('#clearSearchBtn');
    const searchBtnDisabled = await page.evaluate(() => document.querySelector('#onlineSearchBtn').disabled);
    assert(searchBtnDisabled === false, 'Expected #onlineSearchBtn.disabled === false after #clearSearchBtn click');
    console.log('  PASS: Quick Switcher escaped targetKey safely and #onlineSearchBtn recovered on clear.');


    // -------------------------------------------------------------------------
    // Test 9: Approval system (mocked Supabase; never hits production)
    // -------------------------------------------------------------------------
    console.log('[Test 9a] Pending user sees pending screen and no cloud sync...');
    {
      const m = await newMockedPage(browser, url, { email: 'newbie@mellowchords.local', uid: 'u-pending',
        profile: { id: 'u-pending', email: 'newbie@mellowchords.local', username: 'newbie', status: 'pending', is_admin: false } });
      await uiLogin(m.page, 'newbie');
      await m.page.waitForSelector('#pendingGate', { timeout: 5000 });
      const txt = await m.page.textContent('#pendingGate');
      assert(txt.includes('รอแอดมินอนุมัติ'), `Pending screen text missing: ${txt}`);
      await m.page.evaluate(() => syncAll());
      await m.page.waitForTimeout(300);
      assert(!m.log.rest.some(r => /songs|playlists/.test(r)), `Pending user must not sync, saw: ${m.log.rest.join(', ')}`);
      const acct = await m.page.textContent('#acct');
      assert(acct.includes('⏳'), `Expected pending badge on #acct, got ${acct}`);
      const h = await m.page.evaluate(() => document.querySelector('#pendingGate button').getBoundingClientRect().height);
      assert(h >= 44, `Pending-screen button must be >= 44px tall, got ${h}`);
      assert(m.pageErrs.length === 0, `Page errors (9a): ${m.pageErrs.join('; ')}`);
      await m.ctx.close();
      console.log('  PASS: pending screen shown, no songs/playlists requests.');
    }

    console.log('[Test 9b] Missing profiles table degrades gracefully (behaves as before)...');
    {
      const m = await newMockedPage(browser, url, { email: 'old@mellowchords.local', uid: 'u-old', profilesMissing: true });
      await uiLogin(m.page, 'old');
      await m.page.waitForFunction(() => user && !user.isLocal && approval === 'none', undefined, { timeout: 5000 });
      await m.page.waitForFunction(() => document.querySelectorAll('#pendingGate').length === 0);
      await m.page.evaluate(() => syncAll());
      await m.page.waitForTimeout(500);
      assert(m.log.rest.some(r => /GET songs/.test(r)), `Expected cloud sync (GET songs) when profiles table missing, saw: ${m.log.rest.join(', ')}`);
      assert(m.pageErrs.length === 0, `Page errors (9b): ${m.pageErrs.join('; ')}`);
      await m.ctx.close();
      console.log('  PASS: no approval screen and sync proceeds.');
    }

    console.log('[Test 9c] Admin sees pending badge, approvals modal, approve/reject...');
    {
      const rows = [
        { id: 'p1', email: 'alice@mellowchords.local', username: 'alice', status: 'pending', created_at: '2026-11-20T10:00:00Z' },
        { id: 'p2', email: 'bob@mellowchords.local', username: 'bob', status: 'pending', created_at: '2026-11-21T10:00:00Z' }
      ];
      const m = await newMockedPage(browser, url, { email: 'bierbebad@mellowchords.local', uid: 'u-admin', pendingRows: rows,
        profile: { id: 'u-admin', email: 'bierbebad@mellowchords.local', username: 'bierbebad', status: 'approved', is_admin: true } });
      await uiLogin(m.page, 'bierbebad');
      await m.page.waitForFunction(() => document.querySelector('#acct').textContent.includes('🛡️2'), undefined, { timeout: 5000 });
      assert((await m.page.locator('#pendingGate').count()) === 0, 'Admin must not see pending gate');
      // login modal stays open and redraws to the account card
      await m.page.click('.modal button:has-text("อนุมัติผู้สมัคร")');
      await m.page.waitForSelector('.approvalItem', { timeout: 5000 });
      assert((await m.page.locator('.approvalItem').count()) === 2, 'Expected 2 pending rows in approvals modal');
      const bh = await m.page.evaluate(() => document.querySelector('.approveBtn').getBoundingClientRect().height);
      assert(bh >= 44, `Approve button must be >= 44px, got ${bh}`);
      await m.page.click('.approvalItem:has-text("alice") .approveBtn');
      await m.page.waitForTimeout(400);
      const patch = m.log.patches.find(p => p.url.includes('id=eq.p1'));
      assert(patch && patch.body.status === 'approved' && (patch.body.approved_by === 'u-admin' || patch.body.approved_by === null), `Expected approve PATCH for p1, got ${JSON.stringify(m.log.patches)}`);
      await m.page.click('.approvalItem:has-text("bob") .rejectBtn');
      await m.page.waitForTimeout(400);
      const patch2 = m.log.patches.find(p => p.url.includes('id=eq.p2'));
      assert(patch2 && patch2.body.status === 'rejected', `Expected reject PATCH for p2, got ${JSON.stringify(m.log.patches)}`);
      assert(m.pageErrs.length === 0, `Page errors (9c): ${m.pageErrs.join('; ')}`);
      await m.ctx.close();
      console.log('  PASS: admin badge, modal list, approve & reject PATCHes.');
    }

    console.log('[Test 9d] Non-admin approved user has no approvals entry...');
    {
      const m = await newMockedPage(browser, url, { email: 'carol@mellowchords.local', uid: 'u-carol',
        profile: { id: 'u-carol', email: 'carol@mellowchords.local', username: 'carol', status: 'approved', is_admin: false } });
      await uiLogin(m.page, 'carol');
      await m.page.waitForFunction(() => approval === 'approved', undefined, { timeout: 5000 });
      await m.page.waitForSelector('.modal .card');
      const has = await m.page.evaluate(() => [...document.querySelectorAll('.modal button')].some(b => b.textContent.includes('อนุมัติผู้สมัคร')));
      assert(!has, 'Non-admin must not see approvals button');
      await m.ctx.close();
      console.log('  PASS.');
    }

    // -------------------------------------------------------------------------
    // Test 10: RBAC Guards & Admin User Management
    // -------------------------------------------------------------------------
    console.log('[Test 10a] Guest & Regular user cannot see Admin menus and direct #/admin URL redirects to home...');
    {
      // Cold open at /#/admin as Guest
      const g = await newMockedPage(browser, url, { initialUrl: `${url}/#/admin` });
      await g.page.waitForFunction(() => !location.hash.includes('admin') && document.body.dataset.view === 'home', undefined, { timeout: 5000 });
      const guestState = await g.page.evaluate(() => ({
        hdrHidden: document.querySelector('#adminNavBtn').hidden,
        tabHidden: document.querySelector('#bottomAdminTab').hidden,
        viewHidden: document.querySelector('#adminView').hidden,
        bodyIsAdmin: document.body.classList.contains('is-admin')
      }));
      assert(guestState.hdrHidden && guestState.tabHidden && guestState.viewHidden && !guestState.bodyIsAdmin,
        `Guest must have all admin elements hidden: ${JSON.stringify(guestState)}`);
      await g.ctx.close();

      // Logged-in approved regular user (role: 'user', is_active: true)
      const u = await newMockedPage(browser, url, {
        email: 'member@mellowchords.local',
        uid: 'u-member',
        profile: { id: 'u-member', email: 'member@mellowchords.local', username: 'member', role: 'user', is_admin: false, is_active: true, status: 'approved' }
      });
      await uiLogin(u.page, 'member');
      await u.page.waitForFunction(() => approval === 'approved', undefined, { timeout: 5000 });
      await u.page.waitForSelector('.modal .card');
      const userMenuCheck = await u.page.evaluate(() => ({
        hdrHidden: document.querySelector('#adminNavBtn').hidden,
        tabHidden: document.querySelector('#bottomAdminTab').hidden,
        hasManageBtnInModal: [...document.querySelectorAll('.modal button')].some(b => b.textContent.includes('จัดการผู้ใช้'))
      }));
      assert(userMenuCheck.hdrHidden && userMenuCheck.tabHidden && !userMenuCheck.hasManageBtnInModal,
        `Regular user must not see any admin menu/button: ${JSON.stringify(userMenuCheck)}`);

      // Close modal and try direct URL hash navigation (#/admin) & direct show('admin')
      await u.page.click('.modal .box .iconBtn');
      await u.page.evaluate(() => { location.hash = '#/admin'; });
      await u.page.waitForFunction(() => !location.hash.includes('admin') && document.body.dataset.view === 'home', undefined, { timeout: 5000 });
      const afterHash = await u.page.evaluate(() => {
        show('admin');
        return {
          view: document.body.dataset.view,
          adminHidden: document.querySelector('#adminView').hidden,
          hash: location.hash
        };
      });
      assert(afterHash.view === 'home' && afterHash.adminHidden && !afterHash.hash.includes('admin'),
        `Regular user must be redirected to home on admin access: ${JSON.stringify(afterHash)}`);
      assert(u.pageErrs.length === 0, `Page errors (10a): ${u.pageErrs.join('; ')}`);
      await u.ctx.close();
      console.log('  PASS: Admin menus hidden & direct URL redirected to home.');
    }

    console.log('[Test 10b] Inactive user (is_active = false) is blocked from cloud sync and admin access...');
    {
      const m = await newMockedPage(browser, url, {
        email: 'suspended@mellowchords.local',
        uid: 'u-suspended',
        profile: { id: 'u-suspended', email: 'suspended@mellowchords.local', username: 'suspended', role: 'admin', is_admin: true, is_active: false, status: 'approved' }
      });
      await uiLogin(m.page, 'suspended');
      await m.page.waitForSelector('#pendingGate', { timeout: 5000 });
      const gateTxt = await m.page.textContent('#pendingGate');
      assert(gateTxt.includes('ถูกระงับการใช้งาน'), `Expected suspended account message, got: ${gateTxt}`);
      await m.page.evaluate(() => syncAll());
      await m.page.waitForTimeout(300);
      assert(!m.log.rest.some(r => /songs|playlists/.test(r)), `Inactive user must not sync cloud tables, saw: ${m.log.rest.join(', ')}`);
      const isAdm = await m.page.evaluate(() => isAdminUser());
      assert(isAdm === false, 'Inactive user must not have admin access even if role=admin');
      assert(m.pageErrs.length === 0, `Page errors (10b): ${m.pageErrs.join('; ')}`);
      await m.ctx.close();
      console.log('  PASS: Inactive user blocked from sync & admin privileges.');
    }

    console.log('[Test 10c] Admin User Management: list, search, filter, role switch (admin <-> user), activate/deactivate, self-protection & signout guard...');
    {
      const allUsers = [
        { id: 'u-admin', email: 'bierbebad@mellowchords.local', username: 'bierbebad', role: 'admin', is_admin: true, is_active: true, status: 'approved', created_at: '2026-11-18T10:00:00Z' },
        { id: 'u-alice', email: 'alice@band.com', username: 'alice', role: 'user', is_admin: false, is_active: true, status: 'approved', created_at: '2026-11-19T10:00:00Z' },
        { id: 'u-bob', email: 'bob@band.com', username: 'bob', role: 'user', is_admin: false, is_active: false, status: 'approved', created_at: '2026-11-20T10:00:00Z' },
        { id: 'u-new', email: 'rookie@band.com', username: 'rookie', role: 'user', is_admin: false, is_active: true, status: 'pending', created_at: '2026-11-21T10:00:00Z' }
      ];
      const m = await newMockedPage(browser, url, {
        email: 'bierbebad@mellowchords.local',
        uid: 'u-admin',
        allProfiles: allUsers,
        profile: allUsers[0]
      });
      await uiLogin(m.page, 'bierbebad');
      await m.page.waitForFunction(() => isAdminUser() === true, undefined, { timeout: 5000 });

      // Verify Admin menus are visible for Admin
      const adminVis = await m.page.evaluate(() => ({
        hdrHidden: document.querySelector('#adminNavBtn').hidden,
        tabHidden: document.querySelector('#bottomAdminTab').hidden,
        bodyIsAdmin: document.body.classList.contains('is-admin')
      }));
      assert(!adminVis.hdrHidden && !adminVis.tabHidden && adminVis.bodyIsAdmin, `Admin must see admin navigation controls: ${JSON.stringify(adminVis)}`);

      // Open Admin User Management via account modal button
      await m.page.click('.modal .adminManageUsersBtn');
      await m.page.waitForFunction(() => document.body.dataset.view === 'admin' && location.hash === '#/admin', undefined, { timeout: 5000 });
      await m.page.waitForSelector('.adminUserRow', { timeout: 5000 });
      assert((await m.page.locator('.adminUserRow').count()) === 4, 'Expected all 4 users in #adminUserList');

      // Self-protection: Admin's own controls must be disabled
      const selfDisabled = await m.page.evaluate(() => {
        const selfRow = document.querySelector('.adminUserRow[data-user-id="u-admin"]');
        return {
          roleDisabled: selfRow.querySelector('.adminRoleSelect').disabled,
          toggleDisabled: selfRow.querySelector('.toggleActiveBtn').disabled
        };
      });
      assert(selfDisabled.roleDisabled && selfDisabled.toggleDisabled, `Admin own controls must be disabled: ${JSON.stringify(selfDisabled)}`);

      // Search users
      await m.page.fill('#adminSearchInput', 'alice@band.com');
      assert((await m.page.locator('.adminUserRow').count()) === 1, 'Search for alice@band.com should show 1 row');
      await m.page.click('#adminSearchClearBtn');
      assert((await m.page.locator('.adminUserRow').count()) === 4, 'Clearing search should restore 4 rows');

      // Filter inactive users
      await m.page.click('#adminFilterBar [data-admin-filter="inactive"]');
      assert((await m.page.locator('.adminUserRow[data-user-id="u-bob"]').count()) === 1, 'Inactive filter should include bob');
      await m.page.click('#adminFilterBar [data-admin-filter="all"]');
      assert((await m.page.locator('.adminUserRow').count()) === 4, 'All filter should show 4 rows');

      // Change Alice's role: user -> admin (with confirmation modal)
      await m.page.selectOption('.adminUserRow[data-user-id="u-alice"] .adminRoleSelect', 'admin');
      await m.page.waitForSelector('.modal .confirmRoleBtn', { timeout: 5000 });
      await m.page.click('.modal .confirmRoleBtn');
      await m.page.waitForFunction(() => {
        const r = document.querySelector('.adminUserRow[data-user-id="u-alice"]');
        return r && r.dataset.role === 'admin';
      }, undefined, { timeout: 5000 });
      const rolePatch = m.log.patches.find(p => p.url.includes('id=eq.u-alice') && p.body.role === 'admin');
      assert(rolePatch && rolePatch.body.is_admin === true, `Expected PATCH role=admin for u-alice, got ${JSON.stringify(m.log.patches)}`);

      // Deactivate Alice's account: is_active true -> false
      await m.page.click('.adminUserRow[data-user-id="u-alice"] .toggleActiveBtn');
      await m.page.waitForFunction(() => {
        const r = document.querySelector('.adminUserRow[data-user-id="u-alice"]');
        return r && r.dataset.active === 'false';
      }, undefined, { timeout: 5000 });
      const deactPatch = m.log.patches.find(p => p.url.includes('id=eq.u-alice') && p.body.is_active === false);
      assert(!!deactPatch, `Expected PATCH is_active=false for u-alice, got ${JSON.stringify(m.log.patches)}`);

      // Re-activate Bob's account: is_active false -> true
      await m.page.click('.adminUserRow[data-user-id="u-bob"] .toggleActiveBtn');
      await m.page.waitForFunction(() => {
        const r = document.querySelector('.adminUserRow[data-user-id="u-bob"]');
        return r && r.dataset.active === 'true';
      }, undefined, { timeout: 5000 });
      const actPatch = m.log.patches.find(p => p.url.includes('id=eq.u-bob') && p.body.is_active === true);
      assert(!!actPatch, `Expected PATCH is_active=true for u-bob, got ${JSON.stringify(m.log.patches)}`);

      // Sign out while on #adminView -> must redirect home and hide admin UI
      await m.page.evaluate(() => doSignOut());
      await m.page.waitForFunction(() => document.body.dataset.view === 'home' && !location.hash.includes('admin'), undefined, { timeout: 5000 });
      const afterSignOut = await m.page.evaluate(() => ({
        hdrHidden: document.querySelector('#adminNavBtn').hidden,
        tabHidden: document.querySelector('#bottomAdminTab').hidden,
        adminViewHidden: document.querySelector('#adminView').hidden
      }));
      assert(afterSignOut.hdrHidden && afterSignOut.tabHidden && afterSignOut.adminViewHidden,
        `Signing out must hide all admin UI and view: ${JSON.stringify(afterSignOut)}`);
      assert(m.pageErrs.length === 0, `Page errors (10c): ${m.pageErrs.join('; ')}`);
      await m.ctx.close();
      console.log('  PASS: Admin User Management list, search, filter, role switch, active toggle & signout guard verified.');
    }

    // -------------------------------------------------------------------------
    // Test 11: Save Chord Mode Pop-up (Image vs OCR Text + Editable Text)
    // -------------------------------------------------------------------------
    console.log('[Test 11] Save Chord Mode Pop-up (Image vs OCR Text + post-scan editing)...');
    {
      const ocrCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const ocrPage = await ocrCtx.newPage();
      const ocrErrs = [];
      ocrPage.on('pageerror', err => ocrErrs.push(String(err)));
      await ocrPage.goto(url, { waitUntil: 'domcontentloaded' });
      await ocrPage.waitForSelector('#songbook', { timeout: 5000 });

      // Open an unsaved image-based song (simulating web chord fetched from home search)
      await ocrPage.evaluate(() => {
        const fakeWebImgSong = {
          id: 'web-ocr-popup-test-1',
          title: 'เพลงทดสอบ OCR Pop-up',
          artist: 'Test Artist',
          key: 'C',
          text: '',
          images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='],
          parsedChordSheet: {
            originalKey: 'C',
            monospaceText: 'C        G\nทดสอบคอร์ดจากภาพ\nAm       F\nแปลงเป็นข้อความได้ทันที'
          }
        };
        openSong(fakeWebImgSong, 0);
      });
      await ocrPage.waitForSelector('#songView:not([hidden])');
      const saveOcrVisible = await ocrPage.locator('#saveOcrBtn').isVisible();
      assert(saveOcrVisible, 'Expected #saveOcrBtn to be visible on image-based chord');

      // Clicking #saveBtn on unsaved image-only song should open the Save Mode Pop-up
      await ocrPage.click('#saveBtn');
      await ocrPage.waitForSelector('#saveChoiceImageBtn', { timeout: 4000 });
      await ocrPage.waitForSelector('#saveChoiceOcrBtn', { timeout: 4000 });

      // Choose OCR -> edit scanned text -> save to Songbook
      await ocrPage.click('#saveChoiceOcrBtn');
      await ocrPage.waitForSelector('#saveOcrTextArea:visible', { timeout: 4000 });
      const initialScanned = await ocrPage.inputValue('#saveOcrTextArea');
      assert(initialScanned.includes('ทดสอบคอร์ดจากภาพ'), `Expected OCR textarea prefilled, got: ${initialScanned}`);

      await ocrPage.fill('#saveOcrTextArea', 'C        G\nทดสอบคอร์ดที่ปรับแก้แล้ว\nAm       F\nพร้อมเล่นสด 100%');
      await ocrPage.click('#saveOcrConfirmBtn');
      await ocrPage.waitForFunction(() => {
        const b = loadBook();
        return b.some(s => s.id === 'web-ocr-popup-test-1' && s.text.includes('ทดสอบคอร์ดที่ปรับแก้แล้ว'));
      }, undefined, { timeout: 5000 });

      assert(ocrErrs.length === 0, `Page errors (Test 11): ${ocrErrs.join('; ')}`);
      await ocrCtx.close();
      console.log('  PASS: Save Chord Mode Pop-up (Image vs OCR Text + Editable Text) verified.');
    }

    // -------------------------------------------------------------------------
    // Test 12: Friends & Band Groups Management
    // -------------------------------------------------------------------------
    console.log('[Test 12] Friends search/request/accept & Band Group member management...');
    await page.click('#friendsNavBtn');
    await page.waitForSelector('#friendsView:not([hidden])');
    await page.click('[data-fr-tab="search"]');
    await page.fill('#frSearchInput', 'โต้ง');
    await page.click('#frSearchForm button[type="submit"]');
    await page.waitForSelector('[data-fr-act="add"][data-uid="local-u-tong"]', { timeout: 4000 });
    await page.click('[data-fr-act="add"][data-uid="local-u-tong"]');
    // Accept in Local Demo Mode
    await page.waitForSelector('[data-fr-act="accept"]', { timeout: 4000 });
    await page.click('[data-fr-act="accept"]');
    await page.waitForSelector('.badge.green:has-text("เพื่อนกันแล้ว")', { timeout: 4000 });

    // Create Band Group and add accepted friend into the band
    await page.click('[data-fr-tab="groups"]');
    await page.fill('#frNewGroupName', 'The Midnight Band');
    await page.fill('#frNewGroupDesc', 'วงเล่นสดคืนวันศุกร์');
    await page.click('#frCreateGroupForm button[type="submit"]');
    await page.waitForSelector('.fr-group-card:has-text("The Midnight Band")', { timeout: 4000 });
    await page.click('[data-fr-act="add-member"]');
    await page.waitForSelector('.fr-member-chip:has-text("โต้ง กีตาร์")', { timeout: 4000 });
    console.log('  PASS: Friends request/accept & Band Group creation + add member verified.');

    // -------------------------------------------------------------------------
    // Test 13: Real-time Live Room (2-Tab Sync: Presence, Band Group Invite, Song/Key Sync & MIDI)
    // -------------------------------------------------------------------------
    console.log('[Test 13] Real-time Live Room 2-tab sync + 1-click Band Group invite + MIDI Footswitch...');
    {
      // Seed 3 songs in Songbook (Song 1 has BOTH image + text to verify Image-First display, Song 3 will be added mid-session)
      await page.evaluate(() => {
        const seedSongs = [
          {
            id: 'lr-song-1',
            title: 'เพลงเปิดเวที 1',
            artist: 'Band A',
            key: 'C',
            text: '[Verse]\nC       G\nเริ่มเล่นเพลงแรก\nAm      F\nซิงก์พร้อมกันทั้งวง',
            images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='],
            shift: 0,
            savedAt: Date.now()
          },
          {
            id: 'lr-song-2',
            title: 'เพลงฮิตกลางคืน 2',
            artist: 'Band B',
            key: 'G',
            text: '[Chorus]\nG       D\nเปลี่ยนเพลงอัตโนมัติ\nEm      C\nทั้งวงเห็นคอร์ดเดียวกัน',
            images: [],
            shift: 0,
            savedAt: Date.now()
          }
        ];
        saveBook(seedSongs);
      });

      // Tab 1 (Host): Open Live Room, 1-click pick Band Group, create room
      await page.click('#liveRoomNavBtn');
      await page.waitForSelector('#liveRoomView:not([hidden])');
      await page.waitForSelector('[data-lr-pick-group]', { timeout: 4000 });
      await page.click('[data-lr-pick-group]');
      await page.fill('#lrRoomName', 'เวทีซิงก์สดรอบ 3');
      await page.click('#lrCreateSubmitBtn');
      await page.waitForSelector('#lrRoomCodeBadge', { timeout: 5000 });
      const roomCode = (await page.textContent('#lrRoomCodeBadge')).trim();
      assert(roomCode.length === 6, `Expected 6-char room code, got "${roomCode}"`);

      // Verify Image-First display on Song 1 (has both image and text -> image shown first!)
      await page.waitForSelector('#lrChordGallery .lr-chord-img', { timeout: 4000 });
      assert((await page.locator('#lrModeTextBtn').count()) === 1, 'Expected Image/Text switcher when song has both');

      // Verify iPad wide-stage toggle hides/shows sidebar cleanly
      await page.click('#lrToggleSidebarBtn');
      assert((await page.locator('.lr-stage-body.wide-stage').count()) === 1, 'Expected wide-stage class on iPad toggle');
      await page.click('#lrToggleSidebarBtn');

      // Tab 2 (Member): Same browser context so BroadcastChannel & localStorage mirror cross-tab realtime
      const memberPage = await context.newPage();
      const memberErrs = [];
      memberPage.on('pageerror', err => memberErrs.push(String(err)));
      await memberPage.goto(url, { waitUntil: 'domcontentloaded' });
      await memberPage.waitForSelector('#liveRoomNavBtn', { timeout: 5000 });
      await memberPage.click('#liveRoomNavBtn');
      await memberPage.waitForSelector('#lrJoinCodeInput', { timeout: 5000 });
      await memberPage.fill('#lrJoinCodeInput', roomCode);
      await memberPage.click('#lrJoinSubmitBtn');
      await memberPage.waitForSelector('#lrCurrentSongTitle', { timeout: 5000 });

      // Member also sees Image-First on Song 1!
      await memberPage.waitForSelector('#lrChordGallery .lr-chord-img', { timeout: 4000 });

      // Wait for Presence online count to show 2 members
      await page.waitForFunction(() => {
        const bar = document.querySelector('#lrOnlineBar');
        return bar && bar.textContent.includes('(2)');
      }, undefined, { timeout: 5000 });

      // 0) Host adds a 3rd song right from Live Room Setlist panel -> syncs live to Member!
      await page.evaluate(() => {
        const b = loadBook();
        b.push({
          id: 'lr-song-3',
          title: 'เพลงแถมหน้าเวที 3',
          artist: 'Encore Band',
          key: 'D',
          text: 'D  A  Bm  G',
          images: [],
          shift: 0,
          savedAt: Date.now()
        });
        saveBook(b);
      });
      await page.click('#lrAddSongBtn');
      await page.waitForSelector('[data-lr-picker-add="lr-song-3"]', { timeout: 4000 });
      await page.click('[data-lr-picker-add="lr-song-3"]');
      await page.click('.modal button:has-text("เสร็จสิ้น")');
      await memberPage.waitForFunction(() => {
        const list = document.querySelector('.lr-setlist-list');
        return list && list.textContent.includes('เพลงแถมหน้าเวที 3');
      }, undefined, { timeout: 5000 });

      // 1) Host clicks Next Song -> Member syncs to Song 2 immediately
      await page.click('#lrNextSongBtn');
      await memberPage.waitForFunction(() => {
        const t = document.querySelector('#lrCurrentSongTitle');
        return t && t.textContent.includes('เพลงฮิตกลางคืน 2');
      }, undefined, { timeout: 5000 });

      // 2) Host transposes Key +2 -> Member syncs key shift (+2) immediately
      await page.click('#lrKeyUpBtn');
      await page.click('#lrKeyUpBtn');
      await memberPage.waitForFunction(() => {
        const s = document.querySelector('#lrShiftVal');
        return s && s.textContent.includes('+2');
      }, undefined, { timeout: 5000 });

      // 3) MIDI Footswitch on Host -> prevSong syncs both Host & Member back to Song 1
      await page.evaluate(() => {
        window.__mellowModules.midi.simulateAction('prevSong');
      });
      await memberPage.waitForFunction(() => {
        const t = document.querySelector('#lrCurrentSongTitle');
        return t && t.textContent.includes('เพลงเปิดเวที 1');
      }, undefined, { timeout: 5000 });

      // 4) MIDI Footswitch on Member (while locked to Follow Host) -> stays on Song 1
      await memberPage.evaluate(() => {
        window.__mellowModules.midi.simulateAction('nextSong');
      });
      await memberPage.waitForTimeout(300);
      const memberTitleAfterLockedMidi = (await memberPage.textContent('#lrCurrentSongTitle')).trim();
      assert(memberTitleAfterLockedMidi.includes('เพลงเปิดเวที 1'),
        `Expected locked member to stay on Song 1 after MIDI, got "${memberTitleAfterLockedMidi}"`);

      assert(memberErrs.length === 0, `Page errors on Member tab: ${memberErrs.join('; ')}`);
      await memberPage.close();
      console.log(`  PASS: Live Room (${roomCode}) Image-First, In-Room +Add Song Sync, iPad Wide-Stage, 2-tab Presence, Song/Key Sync & MIDI verified.`);
    }

    // -------------------------------------------------------------------------
    // Test 14: iPad Portrait (820x1180) & Landscape (1180x820) Fullscreen Stage Mode
    // -------------------------------------------------------------------------
    console.log('[Test 14] iPad Portrait & Landscape Stage/Focus Mode (#stageQuickSearchBtn & full-width)...');
    {
      const ipadCtx = await browser.newContext({ viewport: { width: 820, height: 1180 } });
      const ipadPage = await ipadCtx.newPage();
      const ipadErrs = [];
      ipadPage.on('pageerror', err => ipadErrs.push(String(err)));
      await ipadPage.goto(url, { waitUntil: 'domcontentloaded' });
      await ipadPage.waitForSelector('#songbook', { timeout: 5000 });

      await ipadPage.evaluate(() => {
        openSong({
          id: 'ipad-stage-1',
          title: 'เพลงทดสอบ iPad เต็มจอ',
          artist: 'iPad Band',
          key: 'C',
          text: '[Chorus]\nC   G   Am   F\nเต็มจอทั้งแนวตั้งและแนวนอน',
          images: []
        }, 0);
      });
      await ipadPage.waitForSelector('#focusBtn', { timeout: 4000 });
      // Verify NORMAL (non-focus) song view on iPad Portrait is 100% full-width (NOT squished into 300px!) and .focusTopBar doesn't overlap Header
      const normalPortrait = await ipadPage.evaluate(() => ({
        paneWidth: document.querySelector('#pane').getBoundingClientRect().width,
        vw: window.innerWidth,
        focusBarHidden: getComputedStyle(document.querySelector('.focusTopBar')).display === 'none'
      }));
      assert(normalPortrait.paneWidth >= normalPortrait.vw * 0.9,
        `Expected full-width #pane in normal iPad Portrait song view, got ${normalPortrait.paneWidth} / ${normalPortrait.vw}`);
      assert(normalPortrait.focusBarHidden, 'Expected .focusTopBar hidden outside Focus Mode so #wakeLockBadge never overlaps Header');

      await ipadPage.click('#focusBtn');
      await ipadPage.waitForSelector('#stageQuickSearchBtn:visible', { timeout: 4000 });

      // Check iPad Portrait width
      const portraitMetrics = await ipadPage.evaluate(() => ({
        paneWidth: document.querySelector('#pane').getBoundingClientRect().width,
        vw: window.innerWidth,
        searchVisible: !document.querySelector('#stageQuickSearchBtn').hidden
      }));
      assert(portraitMetrics.searchVisible, 'Expected #stageQuickSearchBtn visible on iPad Portrait');
      assert(portraitMetrics.paneWidth >= portraitMetrics.vw * 0.9,
        `Expected full-width #pane on iPad Portrait, got ${portraitMetrics.paneWidth} / ${portraitMetrics.vw}`);

      // Switch to iPad Landscape (1180x820)
      await ipadPage.setViewportSize({ width: 1180, height: 820 });
      await ipadPage.waitForTimeout(150);
      const landscapeMetrics = await ipadPage.evaluate(() => ({
        paneWidth: document.querySelector('#pane').getBoundingClientRect().width,
        vw: window.innerWidth,
        searchVisible: !document.querySelector('#stageQuickSearchBtn').hidden
      }));
      assert(landscapeMetrics.searchVisible, 'Expected #stageQuickSearchBtn visible on iPad Landscape');
      assert(landscapeMetrics.paneWidth >= landscapeMetrics.vw * 0.9,
        `Expected full-width #pane on iPad Landscape, got ${landscapeMetrics.paneWidth} / ${landscapeMetrics.vw}`);

      // Clicking #stageQuickSearchBtn opens Quick Song Switcher modal cleanly
      await ipadPage.click('#stageQuickSearchBtn');
      await ipadPage.waitForSelector('.modal', { timeout: 4000 });

      assert(ipadErrs.length === 0, `Page errors (Test 14): ${ipadErrs.join('; ')}`);
      await ipadCtx.close();
      console.log(`  PASS: iPad Portrait (${Math.round(portraitMetrics.paneWidth)}px) & Landscape (${Math.round(landscapeMetrics.paneWidth)}px) fullscreen & #stageQuickSearchBtn verified.`);
    }

    // -------------------------------------------------------------------------
    // Test 15: Precision ChordPro Parser, ChordTextViewer (+/-12 Transpose),
    //          Side-by-Side Verify & Teach Learning Memory, Dynamic Few-Shot Re-parse & Live Room
    // -------------------------------------------------------------------------
    console.log('[Test 15] Precision ChordPro Parser + ChordTextViewer + Verify & Teach + Dynamic Re-parse + Live Room...');
    {
      const cpCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
      const cpPage = await cpCtx.newPage();
      const cpErrs = [];
      cpPage.on('pageerror', err => cpErrs.push(String(err)));
      await cpPage.goto(url, { waitUntil: 'domcontentloaded' });
      await cpPage.waitForSelector('#songbook', { timeout: 5000 });

      // 15a) Verify Transpose Engine (+/-12 semitones, Slash, Complex chords, Smart #/b, Thai vowel guard)
      const unitResults = await cpPage.evaluate(() => {
        const V = window.MellowChordTextViewer;
        const sample = '{comment: Intro}\n[| C | G/B | F#m7b5 | Asus4 |]\n\nเ[C]ธอทำให้ฉัน[Em7]รู้สึก ว่า[G/B]รัก[C6/9]แท้';
        const trUp2 = V.transposeChordPro(sample, 2, 'C', 'auto');     // Key D -> sharps
        const trUp5 = V.transposeChordPro(sample, 5, 'C', 'auto');     // Key F -> flats
        const trDown12 = V.transposeChordPro(sample, -12, 'C', 'auto'); // -12 semitones -> octave C
        const trForceFlat = V.transposeChordPro('[F#m7b5]รัก[G/B]เธอ', 0, 'C', 'flat');
        return { trUp2, trUp5, trDown12, trForceFlat };
      });

      assert(unitResults.trUp2.includes('[| D | A/C# | G#m7b5 | Bsus4 |]'), `Expected +2 bar transpose, got: ${unitResults.trUp2}`);
      assert(unitResults.trUp2.includes('[D]เธอทำให้ฉัน[F#m7]รู้สึก ว่า[A/C#]รัก[D6/9]แท้'),
        `Expected +2 lyric ChordPro & Thai leading vowel snap, got: ${unitResults.trUp2}`);
      assert(unitResults.trUp5.includes('[| F | C/E | Bm7b5 | Dsus4 |]'), `Expected +5 flat key F transpose, got: ${unitResults.trUp5}`);
      assert(unitResults.trDown12.includes('[C]เธอทำให้ฉัน[Em7]รู้สึก'), `Expected -12 semitones clean transpose, got: ${unitResults.trDown12}`);
      assert(unitResults.trForceFlat.includes('[Gbm7b5]รัก[G/B]เธอ'), `Expected forced flat respelling, got: ${unitResults.trForceFlat}`);

      // 15b) Open Chordtabs image song with initial raw AI mistakes -> Side-by-Side Verify & Teach
      await cpPage.evaluate(() => {
        const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR42mP8z8AARMAgAAf4AQH/4m0OAAAAAElFTkSuQmCC';
        const rawMistakeSong = {
          id: 'ct-precision-teach-1',
          title: 'เพลงทดสอบสอนระบบแกะคอร์ด',
          artist: 'Precision Band',
          key: 'C',
          src: 'https://chordtabs.in.th/99999',
          images: [samplePng],
          parsedChordSheet: {
            original_key: 'C',
            source_domain: 'chordtabs',
            is_verified: false,
            rawAiOutput: '{comment: Verse}\n[C]เธอทำให้ฉัน [Em7]รู้สึกรัก[F#rn7b5]มาก',
            chordpro_content: '{comment: Verse}\n[C]เธอทำให้ฉัน [Em7]รู้สึกรัก[F#rn7b5]มาก'
          }
        };
        openSong(rawMistakeSong, 0);
      });

      await cpPage.waitForSelector('#cdvOpenVerifyBtn', { timeout: 4000 });
      await cpPage.click('#cdvOpenVerifyBtn');
      await cpPage.waitForSelector('#cvmOverlay', { timeout: 4000 });
      await cpPage.waitForSelector('#cvmImageViewport img.cvm-orig-img', { timeout: 4000 });
      await cpPage.waitForSelector('#cvmChordProEditor', { timeout: 4000 });

      // Edit ChordPro to fix [F#rn7b5] -> [F#m7b5] and tighten [Em7] directly before รู้สึก
      const correctedChordPro = '{comment: Intro}\n[| C | G/B | Am7 | F |]\n\n{comment: Verse}\n[C]เธอทำให้ฉัน[Em7]รู้สึกรัก[F#m7b5]มาก';
      await cpPage.fill('#cvmChordProEditor', correctedChordPro);

      // Verify live ChordTextViewer preview renders CSS inline-flex pairs (zero spacebars) directly above Thai syllables
      const flexCheck = await cpPage.evaluate(() => {
        const pairs = Array.from(document.querySelectorAll('#cvmLivePreview .ctv-pair'));
        const targetPair = pairs.find(p => p.textContent.includes('รู้สึกรัก'));
        if (!targetPair) return null;
        const cs = getComputedStyle(targetPair);
        const chordEl = targetPair.querySelector('.ctv-chord-slot');
        const lyricEl = targetPair.querySelector('.ctv-lyric-slot');
        const cRect = chordEl.getBoundingClientRect();
        const lRect = lyricEl.getBoundingClientRect();
        return {
          display: cs.display,
          dir: cs.flexDirection,
          leftDelta: Math.abs(cRect.left - lRect.left),
          chordAboveLyric: cRect.bottom <= lRect.top + 2
        };
      });
      assert(
        flexCheck && flexCheck.display === 'inline-flex' && flexCheck.dir === 'column' &&
        flexCheck.leftDelta <= 2 && flexCheck.chordAboveLyric,
        `Expected CSS inline-flex column floating directly above Thai syllable, got: ${JSON.stringify(flexCheck)}`
      );

      // Click "บันทึกและสอนระบบ" (#cvmSaveTeachBtn)
      await cpPage.click('#cvmSaveTeachBtn');
      await cpPage.waitForSelector('.cvm-verify-badge.is-verified', { timeout: 4000 });

      // Verify song DB record updated (original_key, chordpro_content, source_domain, is_verified = true)
      // AND chord_parser_memory stored learned diff rules + verified few-shot example
      const learnedState = await cpPage.evaluate(async () => {
        const book = loadBook();
        const saved = book.find(s => s.id === 'ct-precision-teach-1');
        const mem = await window.MellowChordParser.fetchParserMemory('chordtabs');
        const prompt = window.MellowChordParser.buildVisionSystemPrompt(mem);
        return { saved, mem, prompt };
      });

      assert(learnedState.saved && learnedState.saved.is_verified === true, 'Expected song is_verified = true after Save & Teach');
      assert(learnedState.saved.source_domain === 'chordtabs', `Expected source_domain='chordtabs', got ${learnedState.saved.source_domain}`);
      assert(learnedState.saved.chordpro_content.includes('[F#m7b5]มาก'), 'Expected saved chordpro_content updated');
      assert(learnedState.mem.correctionRules.some(r => r.wrong === '[F#rn7b5]' && r.right === '[F#m7b5]'),
        `Expected learned rule [F#rn7b5] -> [F#m7b5], got: ${JSON.stringify(learnedState.mem.correctionRules)}`);
      assert(learnedState.prompt.includes('LEARNED CORRECTION RULES') && learnedState.prompt.includes('VERIFIED FEW-SHOT CHORDPRO EXAMPLES'),
        'Expected Dynamic Few-Shot Vision System Prompt to inject learned rules & verified examples');

      await cpPage.click('#cvmCloseBtn');

      // 15c) Test "ลองแกะใหม่ (Re-parse)" on a 2nd song applying learned memory + Dynamic Prompt
      const reparseCheck = await cpPage.evaluate(async () => {
        const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR42mP8z8AARMAgAAf4AQH/4m0OAAAAAElFTkSuQmCC';
        let capturedPrompt = '';
        const res = await window.MellowChordParser.parseChordImage(samplePng, {
          songId: 'ct-reparse-song-2',
          sourceDomain: 'chordtabs',
          visionRunner: async (_blob, ctx) => {
            capturedPrompt = ctx.systemPrompt;
            // Simulate AI returning raw mistake [F#rn7b5] which learned rules also guard against
            return {
              title: 'เพลงใหม่หลังเรียนรู้',
              artist: 'AI Band',
              original_key: 'G',
              chordpro_content: '{comment: Chorus}\n[G]ใจยังรัก[F#rn7b5]เธอ[B7]เสมอ'
            };
          }
        });
        return { res, capturedPrompt };
      });

      assert(reparseCheck.capturedPrompt.includes('[F#rn7b5]'), 'Expected dynamic prompt sent to Vision AI to contain learned rule');
      assert(reparseCheck.res.chordpro_content.includes('[F#m7b5]เธอ'),
        `Expected learned memory applied on new parse, got: ${reparseCheck.res.chordpro_content}`);
      assert(reparseCheck.res.memoryApplied.examplesCount >= 1, 'Expected >= 1 verified few-shot example applied');

      // 15d) Verify ChordTextViewer inside Live Room (floating chords + +/-12 transpose sync)
      await cpPage.click('#liveRoomNavBtn');
      await cpPage.waitForSelector('#liveRoomView:not([hidden])');
      await cpPage.fill('#lrRoomName', 'ห้องทดสอบ ChordPro สด');
      await cpPage.click('#lrCreateSubmitBtn');
      await cpPage.waitForSelector('#lrModeTextBtn', { timeout: 4000 });
      await cpPage.click('#lrModeTextBtn');
      await cpPage.waitForSelector('#lrChordSheet .ctv-pair .ctv-chord-pill', { timeout: 4000 });

      // Transpose +2 in Live Room -> [C] becomes [D], [G/B] becomes [A/C#], [F#m7b5] becomes [G#m7b5]
      await cpPage.click('#lrKeyUpBtn');
      await cpPage.click('#lrKeyUpBtn');
      const lrChordsText = await cpPage.evaluate(() =>
        Array.from(document.querySelectorAll('#lrChordSheet .ctv-chord-pill')).map(el => el.textContent.trim())
      );
      assert(lrChordsText.includes('D') && lrChordsText.includes('A/C#') && lrChordsText.includes('G#m7b5'),
        `Expected Live Room ChordTextViewer +2 chords [D, A/C#, G#m7b5], got: ${lrChordsText.join(', ')}`);

      assert(cpErrs.length === 0, `Page errors (Test 15): ${cpErrs.join('; ')}`);
      await cpCtx.close();
      console.log('  PASS: Precision ChordPro, ChordTextViewer (+/-12, Slash/Complex, #/b), Verify & Teach Memory, Dynamic Re-parse & Live Room verified.');
    }

    // -------------------------------------------------------------------------
    // Test 16: User Guide & Version Release Notice Modals
    // -------------------------------------------------------------------------
    console.log('[Test 16] User Guide & Version Release Notice Modals (#userGuideNavBtn, #noticeNavBtn, openAcct banners)...');
    {
      const ugCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const ugPage = await ugCtx.newPage();
      await ugPage.goto(url, { waitUntil: 'domcontentloaded' });
      await ugPage.waitForSelector('#hdr');

      // 16a) Click #userGuideNavBtn in header -> Verify modal opens with sections & button descriptions
      await ugPage.click('#userGuideNavBtn');
      await ugPage.waitForSelector('.modal .guideSection', { timeout: 3000 });
      const guideSections = await ugPage.locator('.modal .guideSectionTitle').count();
      assert(guideSections >= 3, `Expected at least 3 guide sections, got: ${guideSections}`);
      const hasCalibrationBadge = await ugPage.evaluate(() => document.body.innerText.includes('🎯 เทียบภาพ/สอนระบบ'));
      assert(hasCalibrationBadge, 'Expected user guide to describe 🎯 เทียบภาพ/สอนระบบ');
      await ugPage.click('.modal button:has-text("✕ ปิดคู่มือ")');

      // 16b) Click #noticeNavBtn in header -> Verify Version Notice modal opens with v2.8.0
      await ugPage.click('#noticeNavBtn');
      await ugPage.waitForSelector('.modal .noticeItem', { timeout: 3000 });
      const noticeTitle = await ugPage.evaluate(() => document.querySelector('.modal h3')?.textContent || '');
      assert(noticeTitle.includes('Self-Healing Live Room'), `Expected notice title with Self-Healing Live Room, got: ${noticeTitle}`);
      await ugPage.click('.modal button:has-text("✓ รับทราบและเริ่มใช้งาน")');

      // 16c) Open Account / Login modal -> Verify both Notice and User Guide banners exist
      await ugPage.click('#acct');
      await ugPage.waitForSelector('.modal .noticeBanner', { timeout: 3000 });
      await ugPage.waitForSelector('.modal .userGuideBanner', { timeout: 3000 });
      console.log('  PASS: User Guide & Version Release Notice Modals and Login banners verified.');
      await ugCtx.close();
    }

    // -------------------------------------------------------------------------
    // Test 17: v2.8.0 Self-Healing Live Room Disconnect Recovery, 6-Char Cloud Join,
    //          Bulk Add/Delete & Setlist Picker Online Search
    // -------------------------------------------------------------------------
    console.log('[Test 17] v2.8.0 Self-Healing Live Room Sync, 6-Char Cloud Join, Bulk Actions & Setlist Picker Online Search...');
    {
      const lrCtx = await browser.newContext({ viewport: { width: 1280, height: 850 } });
      const hostPage = await lrCtx.newPage();
      const memberPage = await lrCtx.newPage();

      hostPage.on('pageerror', err => pageErrors.push('HostPage: ' + String(err)));
      memberPage.on('pageerror', err => pageErrors.push('MemberPage: ' + String(err)));

      await hostPage.goto(url, { waitUntil: 'domcontentloaded' });
      await hostPage.waitForSelector('#songbook');
      await memberPage.goto(url, { waitUntil: 'domcontentloaded' });
      await memberPage.waitForSelector('#songbook');

      // 17a) Unit-verify Cloud joinRoomByCode queries .eq('room_code', ...) for 6-char codes and .eq('id', ...) for UUIDs (no 22P02 UUID cast error)
      const joinQueryCheck = await hostPage.evaluate(async () => {
        const calls = [];
        const mockSb = {
          from(table) {
            const state = { table, eqs: [], ors: [], upserts: [] };
            calls.push(state);
            const chain = {
              select() { return chain; },
              eq(col, val) { state.eqs.push([col, val]); return chain; },
              or(expr) { state.ors.push(expr); return chain; },
              limit() { return chain; },
              async maybeSingle() {
                return {
                  data: {
                    id: '11111111-2222-3333-4444-555555555555',
                    room_code: 'A7K9P2',
                    name: 'Cloud Stage',
                    host_id: 'host-uuid',
                    setlist_snapshot: [{ id: 's1', title: 'Song 1', _room_display_mode: 'text' }],
                    current_song_index: 0,
                    current_key_shift: 2,
                    is_active: true
                  },
                  error: null
                };
              },
              async upsert(row) { state.upserts.push(row); return { error: null }; }
            };
            return chain;
          }
        };
        const svc = window.MellowLiveRoomService.createService({
          getSupabase: () => mockSb,
          getCurrentUser: () => ({ id: 'member-uuid', username: 'Bassist', isCloud: true }),
          isCloudActive: () => true
        });
        const r1 = await svc.joinRoomByCode('a7k9p2');
        const r2 = await svc.joinRoomByCode('11111111-2222-3333-4444-555555555555');
        return {
          r1DisplayMode: r1.room.display_mode,
          codeCallEqs: calls[0].eqs,
          codeCallOrs: calls[0].ors,
          uuidCallEqs: calls[2].eqs
        };
      });
      assert(joinQueryCheck.codeCallOrs.length === 0, 'Expected joinRoomByCode NOT to use .or() with UUID column');
      assert(joinQueryCheck.codeCallEqs.some(([c, v]) => c === 'room_code' && v === 'A7K9P2'), 'Expected 6-char code to query .eq("room_code", "A7K9P2")');
      assert(joinQueryCheck.uuidCallEqs.some(([c, v]) => c === 'id' && v === '11111111-2222-3333-4444-555555555555'), 'Expected UUID to query .eq("id", uuid)');
      assert(joinQueryCheck.r1DisplayMode === 'text', `Expected persisted display_mode='text', got: ${joinQueryCheck.r1DisplayMode}`);

      // 17b) Seed 3 songs on Host, create a Live Room, join from Member tab, simulate Member WebSocket/Broadcast drop, and verify Self-Healing + 1-tap Force Sync!
      const roomCode = await hostPage.evaluate(async () => {
        const songs = [
          { id: 'sh-1', title: 'เพลงเปิดวง', artist: 'Band A', key: 'C', text: '[C]เนื้อเพลง 1', chordpro_content: '[C]เนื้อเพลง 1' },
          { id: 'sh-2', title: 'เพลงกลางโชว์', artist: 'Band B', key: 'G', text: '[G]เนื้อเพลง 2', chordpro_content: '[G]เนื้อเพลง 2' },
          { id: 'sh-3', title: 'เพลงปิดโชว์', artist: 'Band C', key: 'D', text: '[D]เนื้อเพลง 3', chordpro_content: '[D]เนื้อเพลง 3' }
        ];
        saveBook(songs);
        renderSongbook();
        openLiveRoomView();
        const res = await window.__mellowModules.liveRoomService.createRoom({
          name: 'Friday Stage Test',
          displayMode: 'text',
          songs
        });
        await window.__mellowModules.liveRoom.joinByCodeAndEnter(res.room.room_code, { forceRole: 'host' });
        return res.room.room_code;
      });

      await memberPage.evaluate(async (code) => {
        openLiveRoomView();
        await window.__mellowModules.liveRoom.joinByCodeAndEnter(code, { forceRole: 'member', displayName: 'Guitarist' });
      }, roomCode);

      await memberPage.waitForSelector('#lrForceSyncBtn', { timeout: 4000 });
      await hostPage.waitForSelector('#lrHostPushSyncBtn', { timeout: 4000 });

      // Simulate Member losing realtime packet while Host changes to Song #3 (+2 key shift):
      await hostPage.evaluate(async () => {
        const raw = JSON.parse(localStorage.getItem('mellowchords.liverooms.local.v1') || '[]');
        if (raw[0]) {
          raw[0].current_song_index = 2;
          raw[0].current_song_id = 'sh-3';
          raw[0].current_key_shift = 2;
          localStorage.setItem('mellowchords.liverooms.local.v1', JSON.stringify(raw));
        }
      });

      await memberPage.click('#lrForceSyncBtn');
      await memberPage.waitForFunction(
        () => document.querySelector('#lrCurrentSongTitle')?.textContent?.includes('เพลงปิดโชว์'),
        undefined,
        { timeout: 4000 }
      );
      const syncedShiftText = await memberPage.locator('#lrShiftVal').textContent();
      assert(syncedShiftText && syncedShiftText.includes('+2'), `Expected synced key shift +2 after #lrForceSyncBtn, got: ${syncedShiftText}`);

      // 17c) Verify Bulk Add to Setlist & Setlist Picker Online Search work without ReferenceError
      const bulkAndPickerOk = await hostPage.evaluate(async () => {
        const pls = [{ id: 'pl-qa-1', name: 'QA Setlist', songIds: ['sh-1'], shared: false, updatedAt: Date.now() }];
        setPls(pls);
        renderPlaylists();
        openPlaylist('pl-qa-1');
        openSetlistSongPicker(getPls()[0]);
        const onlineTab = Array.from(document.querySelectorAll('.sp-tab')).find(b => b.textContent.includes('ออนไลน์'));
        if (onlineTab) onlineTab.click();
        const inp = document.querySelector('.sp-online-form input');
        if (inp) {
          inp.value = 'เพลงเปิดวง';
          inp.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
        await new Promise(r => setTimeout(r, 400));
        const onlineItemsCount = document.querySelectorAll('.sp-pane:not([hidden]) .sp-list .sp-item').length;
        window.__mellowModules.setlistPicker.close();
        return { onlineItemsCount };
      });
      assert(bulkAndPickerOk.onlineItemsCount >= 1, `Expected Setlist Picker online search to return >= 1 DB-first result, got: ${bulkAndPickerOk.onlineItemsCount}`);

      console.log('  PASS: Self-Healing Live Room Sync, 6-char Cloud Join, Force Resync & Setlist Picker Online Search verified.');
      await lrCtx.close();
    }

    // -------------------------------------------------------------------------
    // Test 18: Audit Regression Suite (Mobile Nav, iPad Dock, Z-Index, RBAC, Admin Filter, Offline Gate)
    // -------------------------------------------------------------------------
    console.log('[Test 18] Audit regression checks (Mobile #bottomNav, iPad .dock, Z-Index, RBAC, Admin Filter, Offline Gate)...');
    {
      const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const mobPage = await mobCtx.newPage();
      const mobErrs = [];
      mobPage.on('pageerror', e => mobErrs.push(String(e)));
      await mobPage.goto(url, { waitUntil: 'domcontentloaded' });
      await mobPage.waitForSelector('#songbook', { timeout: 5000 });

      const mobAudit = await mobPage.evaluate(() => {
        const tabs = Array.from(document.querySelectorAll('#bottomNav .navTab'))
          .filter(b => !b.hidden && getComputedStyle(b).display !== 'none')
          .map(b => ({ nav: b.dataset.nav, rect: b.getBoundingClientRect() }));
        filterMode = 'fav';
        document.querySelector('#adminFilterBar [data-admin-filter="inactive"]').click();
        const filterIsolation = { filterMode, adminFilter };
        openAcct({ required: true });
        const loginModal = document.getElementById('requiredLoginModal');
        const acctOk = Boolean(
          loginModal &&
          !loginModal.textContent.includes('<b>') &&
          Array.from(loginModal.querySelectorAll('button')).some(b => b.textContent.includes('ออฟไลน์'))
        );
        if (loginModal) loginModal.remove();
        return {
          tabsCount: tabs.length,
          allTabsInViewport: tabs.every(t => t.rect.bottom <= 845 && t.rect.width > 40),
          refetchHoisted: typeof refetchSongImageByTitleAndArtist === 'function',
          noEmailPrefixBypass: isKnownSuperAdmin({ email: 'admin@evil.example' }) === false,
          zToast: Number(getComputedStyle(document.getElementById('toast')).zIndex),
          hasPrimaryVar: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim().length > 0,
          filterIsolation,
          acctOk
        };
      });
      assert(mobAudit.tabsCount === 5 && mobAudit.allTabsInViewport, `Mobile #bottomNav tabs clipped: ${JSON.stringify(mobAudit)}`);
      assert(mobAudit.refetchHoisted, 'refetchSongImageByTitleAndArtist must be top-level');
      assert(mobAudit.noEmailPrefixBypass, 'isKnownSuperAdmin must not bypass RBAC by email prefix');
      assert(mobAudit.zToast >= 9999, `Toast z-index must be >= 9999, got ${mobAudit.zToast}`);
      assert(mobAudit.hasPrimaryVar, 'Missing --primary CSS variable alias');
      assert(mobAudit.filterIsolation.filterMode === 'fav' && mobAudit.filterIsolation.adminFilter === 'inactive', `Admin filter leaked into songbook: ${JSON.stringify(mobAudit.filterIsolation)}`);
      assert(mobAudit.acctOk, 'openAcct must render clean HTML and include offline mode button');
      assert(mobErrs.length === 0, `Mobile audit page errors: ${mobErrs.join('; ')}`);
      await mobCtx.close();

      const ipadCtx = await browser.newContext({ viewport: { width: 1024, height: 1366 } });
      const ipadPage = await ipadCtx.newPage();
      await ipadPage.goto(url, { waitUntil: 'domcontentloaded' });
      await ipadPage.waitForSelector('#songbook', { timeout: 5000 });
      await ipadPage.evaluate(() => openSong({ id: 'qa-ipad-1', title: 'iPad Dock Test', key: 'C', text: 'C G Am F' }, 0));
      await ipadPage.waitForSelector('#songView:not([hidden])');
      const dockBottomPx = await ipadPage.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.dock')).bottom));
      assert(dockBottomPx >= 70, `Expected .dock bottom >= 70px on 1024x1366 portrait to clear #bottomNav, got ${dockBottomPx}px`);
      await ipadCtx.close();
      console.log('  PASS: Audit regression checks passed.');
    }

    // -------------------------------------------------------------------------
    // Test 19: Fullscreen (Stage Focus Mode + Image Lightbox) Search, New Tab & Tab Bar
    // -------------------------------------------------------------------------
    console.log('[Test 19] Fullscreen Focus Mode & Image Lightbox (Search, New Tab, Tab Switch, Z-Index, Escape)...');
    {
      const fsCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const fsPage = await fsCtx.newPage();
      const fsErrs = [];
      fsPage.on('pageerror', e => fsErrs.push(String(e)));
      await fsPage.goto(url, { waitUntil: 'domcontentloaded' });
      await fsPage.waitForSelector('#songbook', { timeout: 5000 });

      const svg1 = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="100%" height="100%" fill="#111"/><text x="20" y="150" fill="#fff" font-size="24">IMG-SONG-1</text></svg>');
      const svg2 = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="100%" height="100%" fill="#222"/><text x="20" y="150" fill="#fbbf24" font-size="24">IMG-SONG-2</text></svg>');

      await fsPage.evaluate(({ img1, img2 }) => {
        const seeded = [
          { id: 'fs-img-1', title: 'เพลงภาพหนึ่ง', artist: 'Artist A', key: 'C', text: '', images: [img1] },
          { id: 'fs-img-2', title: 'เพลงภาพสอง', artist: 'Artist B', key: 'G', text: '', images: [img2] },
          { id: 'fs-txt-3', title: 'เพลงเนื้อล้วน', artist: 'Artist C', key: 'D', text: '[D]ทดสอบเนื้อล้วน [A]ไม่ใช้ภาพ', images: [] }
        ];
        saveBook(seeded);
        renderSongbook();
        openSong(seeded[0], 0);
      }, { img1: svg1, img2: svg2 });

      await fsPage.waitForSelector('#songView:not([hidden])', { timeout: 4000 });
      await fsPage.click('#focusBtn');
      await fsPage.waitForSelector('#stageNewTabBtn:visible', { timeout: 4000 });

      // 19a) Verify Focus Mode top bar buttons + tab bar layout on narrow 390px phone (no overlap!)
      const focusLayout = await fsPage.evaluate(() => {
        const searchRect = document.querySelector('#stageQuickSearchBtn').getBoundingClientRect();
        const newTabRect = document.querySelector('#stageNewTabBtn').getBoundingClientRect();
        const exitRect = document.querySelector('#exitFocus').getBoundingClientRect();
        const tabBarRect = document.querySelector('#songTabBar').getBoundingClientRect();
        return {
          focusOn: document.body.classList.contains('focus'),
          tabBarVisible: !document.querySelector('#songTabBar').hidden,
          sameRow: Math.abs(searchRect.top - exitRect.top) < 8 && Math.abs(newTabRect.top - exitRect.top) < 8,
          noOverlap: Math.max(searchRect.bottom, newTabRect.bottom, exitRect.bottom) <= tabBarRect.top + 2,
          inViewport: exitRect.right <= 392
        };
      });
      assert(focusLayout.focusOn && focusLayout.tabBarVisible, `Focus Mode + tab bar should be active: ${JSON.stringify(focusLayout)}`);
      assert(focusLayout.sameRow && focusLayout.noOverlap && focusLayout.inViewport, `Focus top bar wrapped or overlapped tab bar on 390px mobile: ${JSON.stringify(focusLayout)}`);

      // 19b) Click #stageNewTabBtn -> opens Quick Switcher in New Tab mode -> add Song 2 in new tab while staying in Focus Mode
      await fsPage.click('#stageNewTabBtn');
      await fsPage.waitForSelector('.modal .quickSwitcherBox', { timeout: 4000 });
      await fsPage.locator('.modal .qsItem:has-text("เพลงภาพสอง")').first().click();
      await fsPage.waitForFunction(() => document.querySelector('#cTitle')?.textContent?.includes('เพลงภาพสอง'), undefined, { timeout: 4000 });
      const afterFocusTab = await fsPage.evaluate(() => ({
        focusStillOn: document.body.classList.contains('focus'),
        tabCount: document.querySelectorAll('#songTabList .songTab').length
      }));
      assert(afterFocusTab.focusStillOn && afterFocusTab.tabCount === 2, `Expected 2 tabs while remaining in Focus Mode: ${JSON.stringify(afterFocusTab)}`);

      // Exit focus mode, open Image Lightbox fullscreen, and verify search + new tab + tab switching inside #lightbox
      await fsPage.click('#exitFocus');
      await fsPage.waitForSelector('#openImgLightboxBtn:visible', { timeout: 4000 });
      await fsPage.click('#openImgLightboxBtn');
      await fsPage.waitForSelector('#lightbox:not([hidden])', { timeout: 4000 });

      const lbInitial = await fsPage.evaluate(() => ({
        searchVis: !document.querySelector('#lbSongActions').hidden,
        tabBarVis: !document.querySelector('#lbTabBar').hidden,
        lbTabCount: document.querySelectorAll('#lbTabList .songTab').length,
        lbSrc: document.querySelector('#lbImg').src
      }));
      assert(lbInitial.searchVis && lbInitial.tabBarVis && lbInitial.lbTabCount === 2, `Lightbox controls/tabs missing: ${JSON.stringify(lbInitial)}`);
      assert(lbInitial.lbSrc.includes('IMG-SONG-2'), `Expected lightbox to show IMG-SONG-2, got: ${lbInitial.lbSrc}`);

      // 19c) Click #lbNewTabBtn -> modal renders ABOVE lightbox (z-index > 1200) -> Escape closes modal ONLY, keeping #lightbox open
      await fsPage.click('#lbNewTabBtn');
      await fsPage.waitForSelector('.modal.is-over-lightbox', { timeout: 4000 });
      const modalLayer = await fsPage.evaluate(() => ({
        modalZ: Number(getComputedStyle(document.querySelector('.modal.is-over-lightbox')).zIndex),
        lbZ: Number(getComputedStyle(document.querySelector('#lightbox')).zIndex)
      }));
      assert(modalLayer.modalZ > modalLayer.lbZ, `Expected Quick Switcher z-index (${modalLayer.modalZ}) > lightbox (${modalLayer.lbZ})`);

      await fsPage.keyboard.press('Escape');
      const afterEsc = await fsPage.evaluate(() => ({
        modalGone: !document.querySelector('.modal.is-over-lightbox'),
        lbStillOpen: !document.querySelector('#lightbox').hidden
      }));
      assert(afterEsc.modalGone && afterEsc.lbStillOpen, `Escape should close modal first without closing lightbox: ${JSON.stringify(afterEsc)}`);

      // 19d) Switch tab inside #lbTabList back to Song 1 -> #lightbox stays open and updates #lbImg to IMG-SONG-1
      await fsPage.locator('#lbTabList .songTab:has-text("เพลงภาพหนึ่ง")').first().click();
      await fsPage.waitForFunction(() => (document.querySelector('#lbImg')?.src || '').includes('IMG-SONG-1'), undefined, { timeout: 4000 });
      const lbStillOpenAfterTab = await fsPage.evaluate(() => !document.querySelector('#lightbox').hidden);
      assert(lbStillOpenAfterTab, 'Lightbox should remain open when switching to another image song tab');

      // 19e) Search & open text-only song from #lbSearchBtn -> cleanly closes #lightbox and displays text chord sheet
      await fsPage.click('#lbSearchBtn');
      await fsPage.waitForSelector('.modal.is-over-lightbox', { timeout: 4000 });
      await fsPage.locator('.modal .qsItem:has-text("เพลงเนื้อล้วน")').first().click();
      await fsPage.waitForFunction(() => document.querySelector('#lightbox').hidden && document.querySelector('#cTitle')?.textContent?.includes('เพลงเนื้อล้วน'), undefined, { timeout: 4000 });

      // 19f) Live Room lightbox mode hides personal song actions and tab bar
      const lrLbCheck = await fsPage.evaluate((img1) => {
        openLightbox(img1, { songs: [{ id: 'lr-1', title: 'LR Song', key: 'C' }], currentIndex: 0 });
        const res = {
          actionsHidden: document.querySelector('#lbSongActions').hidden,
          tabBarHidden: document.querySelector('#lbTabBar').hidden
        };
        closeLightbox();
        return res;
      }, svg1);
      assert(lrLbCheck.actionsHidden && lrLbCheck.tabBarHidden, `Live Room lightbox should hide personal song tabs/actions: ${JSON.stringify(lrLbCheck)}`);

      assert(fsErrs.length === 0, `Fullscreen E2E page errors: ${fsErrs.join('; ')}`);
      await fsCtx.close();
      console.log('  PASS: Fullscreen Focus Mode & Image Lightbox Search, New Tab, Tab Switch & Z-Index verified.');
    }

    // -------------------------------------------------------------------------
    // Test 20: Live Room Synced Song Preparation Tabs & Host-Screen Mirroring
    //          (Queue Tabs, Tab Switch Sync, Image->Text Auto-Parse Broadcast,
    //           Key ±12 & #/b Sync, Per-Tab Key Memory, and Lightbox Mirroring)
    // -------------------------------------------------------------------------
    console.log('[Test 20] Live Room Synced Song Preparation Tabs & Host-Screen Mirroring (Image/Text, Auto-Parse, Key ±12 & Lightbox)...');
    {
      const rtCtx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      const hostPage = await rtCtx.newPage();
      const memberPage = await rtCtx.newPage();
      const rtErrs = [];
      hostPage.on('pageerror', e => rtErrs.push('Host: ' + String(e)));
      memberPage.on('pageerror', e => rtErrs.push('Member: ' + String(e)));

      await hostPage.goto(url, { waitUntil: 'domcontentloaded' });
      await hostPage.waitForSelector('#songbook', { timeout: 5000 });
      await memberPage.goto(url, { waitUntil: 'domcontentloaded' });
      await memberPage.waitForSelector('#songbook', { timeout: 5000 });

      const png1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR42mP8z8AARMAgAAf4AQH/4m0OAAAAAElFTkSuQmCC';
      const png2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR42mNk+M9QzwAEAAmGAYCF+y2zAAAAAElFTkSuQmCC';
      const png3 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR42mNkYPj/nwEIAAmGAYD13L2qAAAAAElFTkSuQmCC';

      const roomCode = await hostPage.evaluate(async ({ img1, img2, img3 }) => {
        // Stub parseChordImage on Host so image-only Song 2 parses deterministically offline
        if (window.MellowChordParser) {
          const origParse = window.MellowChordParser.parseChordImage;
          window.MellowChordParser.parseChordImage = async function (blobOrSrc, opts) {
            if (opts && opts.songId === 'rt-song-2') {
              return {
                title: 'เพลงขอคิวถัดไปแท็บ 2',
                artist: 'Request Band',
                original_key: 'G',
                source_domain: 'chordtabs',
                chordpro_content: '{comment: Chorus}\n[G]เพลงขอจากลูกค้า[F#m7b5]ซิงก์ทั้งวง[B7]ทันที'
              };
            }
            return origParse.call(this, blobOrSrc, opts);
          };
        }

        const song1 = {
          id: 'rt-song-1',
          title: 'เพลงเปิดโชว์แท็บ 1',
          artist: 'Opener Band',
          key: 'C',
          original_key: 'C',
          chordpro_content: '{comment: Intro}\n[| C | G | Am | F |]\n\n[C]เริ่มเพลงแรก[G]ของวง',
          text: '',
          images: [img1],
          shift: 0
        };
        const song2 = {
          id: 'rt-song-2',
          title: 'เพลงขอคิวถัดไปแท็บ 2',
          artist: 'Request Band',
          key: 'G',
          original_key: 'G',
          chordpro_content: '',
          text: '',
          images: [img2],
          shift: 0
        };
        const song3 = {
          id: 'rt-song-3',
          title: 'เพลงนอกเซ็ตเพิ่มเข้าแท็บ 3',
          artist: 'Encore Band',
          key: 'D',
          original_key: 'D',
          chordpro_content: '[D]เพลงนอกเซ็ต[A]เพิ่มสด',
          text: '',
          images: [img3],
          shift: 0
        };
        saveBook([song1, song2, song3]);
        renderSongbook();
        openLiveRoomView();
        const res = await window.__mellowModules.liveRoomService.createRoom({
          name: 'ห้องซิงก์แท็บทั้งวง',
          displayMode: 'image',
          songs: [song1, song2]
        });
        await window.__mellowModules.liveRoom.joinByCodeAndEnter(res.room.room_code, { forceRole: 'host' });
        return res.room.room_code;
      }, { img1: png1, img2: png2, img3: png3 });

      await memberPage.evaluate(async (code) => {
        openLiveRoomView();
        await window.__mellowModules.liveRoom.joinByCodeAndEnter(code, { forceRole: 'member', displayName: 'มือเบส' });
      }, roomCode);

      // 20a) Initial Room Tab Bar & Mirror Badge on Member
      await hostPage.waitForSelector('#lrTabList .lr-room-tab.active', { timeout: 4000 });
      await memberPage.waitForSelector('#lrTabList .lr-room-tab.active', { timeout: 4000 });
      const initMemberState = await memberPage.evaluate(() => ({
        tabCount: document.querySelectorAll('#lrTabList .lr-room-tab').length,
        mirrorBadge: document.querySelector('.lr-tab-mirror-badge')?.textContent?.trim() || '',
        hasImg: document.querySelectorAll('#lrChordGallery .lr-chord-img').length > 0,
        title: document.querySelector('#lrCurrentSongTitle')?.textContent?.trim() || ''
      }));
      assert(initMemberState.tabCount === 1 && initMemberState.title.includes('เพลงเปิดโชว์แท็บ 1'),
        `Expected 1 active synced room tab on Member, got: ${JSON.stringify(initMemberState)}`);
      assert(initMemberState.mirrorBadge.includes('อิงหน้าจอ Host') && initMemberState.hasImg,
        `Expected Member mirror badge & Image mode initially, got: ${JSON.stringify(initMemberState)}`);

      // 20b) Host prepares Song 2 (in setlist) AND Song 3 (outside setlist) as background Room Tabs ("📌 ไว้รอ")
      await hostPage.click('#lrTabAddBtn');
      await hostPage.waitForSelector('.modal .quickSwitcherBox', { timeout: 4000 });
      await hostPage.locator('.modal .qsItemRow:has-text("เพลงขอคิวถัดไปแท็บ 2") .qsTabBtn').first().click();

      await memberPage.waitForFunction(
        () => document.querySelectorAll('#lrTabList .lr-room-tab').length === 2,
        undefined,
        { timeout: 4000 }
      );
      const afterQueueTab2 = await memberPage.evaluate(() => ({
        stillOnSong1: (document.querySelector('#lrCurrentSongTitle')?.textContent || '').includes('เพลงเปิดโชว์แท็บ 1'),
        tabs: Array.from(document.querySelectorAll('#lrTabList .lr-room-tab .songTabTitle')).map(el => el.textContent.trim())
      }));
      assert(afterQueueTab2.stillOnSong1 && afterQueueTab2.tabs[1] === 'เพลงขอคิวถัดไปแท็บ 2',
        `Background tab queue should not interrupt Song 1 on Member: ${JSON.stringify(afterQueueTab2)}`);

      // Queue Song 3 (not yet in room setlist) via #lrNewTabStageBtn
      await hostPage.click('#lrNewTabStageBtn');
      await hostPage.waitForSelector('.modal .quickSwitcherBox', { timeout: 4000 });
      await hostPage.locator('.modal .qsItemRow:has-text("เพลงนอกเซ็ตเพิ่มเข้าแท็บ 3") .qsTabBtn').first().click();
      await memberPage.waitForFunction(
        () => document.querySelectorAll('#lrTabList .lr-room-tab').length === 3,
        undefined,
        { timeout: 4000 }
      );

      // 20c) Host clicks Tab 2 -> whole band switches immediately to Song 2
      await hostPage.locator('#lrTabList .lr-room-tab:has-text("เพลงขอคิวถัดไปแท็บ 2")').click();
      await memberPage.waitForFunction(
        () => (document.querySelector('#lrCurrentSongTitle')?.textContent || '').includes('เพลงขอคิวถัดไปแท็บ 2'),
        undefined,
        { timeout: 4000 }
      );

      // 20d) Host switches Image-Only Song 2 to Text mode -> auto-parses & syncs ChordPro + Key +2 + Flat (♭) + ±12 to Member!
      await hostPage.click('#lrModeTextBtn');
      await hostPage.waitForSelector('#lrChordSheet .ctv-chord-pill', { timeout: 5000 });
      await memberPage.waitForSelector('#lrChordSheet .ctv-chord-pill', { timeout: 5000 });

      const memberParsedChords = await memberPage.evaluate(() =>
        Array.from(document.querySelectorAll('#lrChordSheet .ctv-chord-pill')).map(el => el.textContent.trim())
      );
      assert(memberParsedChords.includes('G') && memberParsedChords.includes('F#m7b5') && memberParsedChords.includes('B7'),
        `Expected Member to receive auto-parsed Text chords [G, F#m7b5, B7], got: ${memberParsedChords.join(', ')}`);

      // Host transposes Key +2 (G -> A) and switches accidental to Flat (♭)
      await hostPage.click('#lrKeyUpBtn');
      await hostPage.click('#lrKeyUpBtn');
      await hostPage.click('[data-lr-acc="flat"]');

      await memberPage.waitForFunction(() => {
        const pills = Array.from(document.querySelectorAll('#lrChordSheet .ctv-chord-pill')).map(el => el.textContent.trim());
        return pills.includes('A') && pills.includes('Abm7b5') && pills.includes('Db7');
      }, undefined, { timeout: 4000 });

      const memberTransposedMeta = await memberPage.evaluate(() => ({
        playKey: document.querySelector('#lrPlayKeyVal')?.textContent?.trim() || '',
        shiftText: document.querySelector('#lrShiftVal')?.textContent?.trim() || '',
        activeTabKey: document.querySelector('#lrTabList .lr-room-tab.active .songTabKey')?.textContent?.trim() || ''
      }));
      assert(
        memberTransposedMeta.playKey === 'A' &&
        memberTransposedMeta.shiftText.includes('+2') &&
        memberTransposedMeta.activeTabKey.includes('A (+2)'),
        `Expected Member key/tab badge to reflect A (+2), got: ${JSON.stringify(memberTransposedMeta)}`
      );

      // Verify full +12 octave shift syncs cleanly without DB constraint clamping loss
      await hostPage.evaluate(() => window.__mellowModules.liveRoom.changeKeyShift(12));
      await memberPage.waitForFunction(
        () => (document.querySelector('#lrShiftVal')?.textContent || '').includes('+12'),
        undefined,
        { timeout: 4000 }
      );
      // Restore Tab 2 to +2 and Auto accidental
      await hostPage.evaluate(() => window.__mellowModules.liveRoom.changeKeyShift(2));
      await hostPage.click('[data-lr-acc="auto"]');
      await memberPage.waitForFunction(
        () => (document.querySelector('#lrShiftVal')?.textContent || '').includes('+2'),
        undefined,
        { timeout: 4000 }
      );

      // 20e) Per-Tab Key Shift Memory: switch to Tab 1 (0) and back to Tab 2 (+2)
      await hostPage.locator('#lrTabList .lr-room-tab:has-text("เพลงเปิดโชว์แท็บ 1")').click();
      await memberPage.waitForFunction(
        () => (document.querySelector('#lrCurrentSongTitle')?.textContent || '').includes('เพลงเปิดโชว์แท็บ 1') &&
              (document.querySelector('#lrShiftVal')?.textContent || '').includes('+0'),
        undefined,
        { timeout: 4000 }
      );
      await hostPage.locator('#lrTabList .lr-room-tab:has-text("เพลงขอคิวถัดไปแท็บ 2")').click();
      await memberPage.waitForFunction(
        () => (document.querySelector('#lrCurrentSongTitle')?.textContent || '').includes('เพลงขอคิวถัดไปแท็บ 2') &&
              (document.querySelector('#lrShiftVal')?.textContent || '').includes('+2'),
        undefined,
        { timeout: 4000 }
      );

      // 20f) Fullscreen Lightbox (#lightbox) Host-Screen Mirroring (Room Tabs, Key Shift, Image <-> Chord Text)
      await hostPage.click('#lrOpenFullscreenBtn');
      await memberPage.click('#lrOpenFullscreenBtn');
      await hostPage.waitForSelector('#lightbox:not([hidden]) #lbChordMount:not([hidden]) .ctv-chord-pill', { timeout: 4000 });
      await memberPage.waitForSelector('#lightbox:not([hidden]) #lbChordMount:not([hidden]) .ctv-chord-pill', { timeout: 4000 });

      const lbTabCounts = {
        host: await hostPage.locator('#lbTabList .lr-room-tab').count(),
        member: await memberPage.locator('#lbTabList .lr-room-tab').count()
      };
      assert(lbTabCounts.host === 3 && lbTabCounts.member === 3,
        `Expected 3 synced Room Tabs inside Fullscreen Lightbox, got: ${JSON.stringify(lbTabCounts)}`);

      // Host increments key inside Fullscreen Lightbox (+2 -> +3) -> Member's Fullscreen Lightbox updates live!
      await hostPage.click('#lbKeyUp');
      await memberPage.waitForFunction(
        () => (document.querySelector('#lbKeyBadge')?.textContent || '').includes('(+3)'),
        undefined,
        { timeout: 4000 }
      );

      // Host toggles Fullscreen Lightbox from Chord Text -> Image -> Chord Text -> Member's Lightbox mirrors mode without closing!
      await hostPage.click('#lbModeToggleBtn');
      await memberPage.waitForFunction(
        () => !document.querySelector('#lightbox').hidden && !document.querySelector('#lbImg').hidden && document.querySelector('#lbChordMount').hidden,
        undefined,
        { timeout: 4000 }
      );
      await hostPage.click('#lbModeToggleBtn');
      await memberPage.waitForFunction(
        () => !document.querySelector('#lightbox').hidden && !document.querySelector('#lbChordMount').hidden,
        undefined,
        { timeout: 4000 }
      );

      await hostPage.click('#lbClose');
      await memberPage.click('#lbClose');

      // 20g) Global #hdrSearchBtn stays inside Live Room + Host closes Tab 3 -> syncs to Member
      await hostPage.click('#hdrSearchBtn');
      await hostPage.waitForSelector('.modal .quickSwitcherBox', { timeout: 4000 });
      const stayedInLiveView = await hostPage.evaluate(() => document.body.dataset.view === 'live-room');
      assert(stayedInLiveView, 'Expected #hdrSearchBtn inside active Live Room to keep view="live-room"');
      await hostPage.keyboard.press('Escape');

      await hostPage.locator('#lrTabList .lr-room-tab:has-text("เพลงนอกเซ็ตเพิ่มเข้าแท็บ 3") [data-lr-tab-close]').click();
      await memberPage.waitForFunction(
        () => document.querySelectorAll('#lrTabList .lr-room-tab').length === 2,
        undefined,
        { timeout: 4000 }
      );

      assert(rtErrs.length === 0, `Live Room Tabs E2E page errors: ${rtErrs.join('; ')}`);
      await rtCtx.close();
      console.log('  PASS: Live Room Synced Song Tabs, Background Tab Queue, Image->Text Auto-Parse, Key ±12/#/b Sync, Per-Tab Key Memory & Lightbox Mirroring verified.');
    }

    assert(pageErrors.length === 0, `Page errors occurred: ${pageErrors.join('; ')}`);
    assert(consoleErrors.length === 0, `Console errors occurred: ${consoleErrors.join('; ')}`);
    assert(softFailures.length === 0, `Subtest failures: ${softFailures.join('; ')}`);

    console.log('\n✅ ALL 20 E2E, RBAC, FRIENDS/GROUPS, SELF-HEALING LIVE ROOM, SYNCED ROOM TABS, MIDI, IPAD STAGE, PRECISION CHORD PARSER, FULLSCREEN TABS & QA TESTS PASSED!');
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch(err => {
  console.error('\n❌ E2E FAILED:', err);
  process.exit(1);
});
