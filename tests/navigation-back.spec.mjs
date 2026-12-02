import { expect, test as base } from '@playwright/test';
import { readFileSync } from 'node:fs';

const test = base.extend({
  consoleGate: [async ({ page, baseURL }, use) => {
    const errors = [];
    const allowedOrigin = new URL(baseURL).origin;
    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(`console: ${message.text()}`);
    });
    page.on('request', request => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== allowedOrigin) errors.push(`external request: ${url.origin}`);
    });
    await use();
    expect(errors).toEqual([]);
  }, { auto: true }]
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('mgc-companion-local-state')) {
      localStorage.setItem('mgc-companion-local-state', JSON.stringify({
        schemaVersion: 4,
        setup: { onboarding: { version: 'companion-onboarding-candidate-8-v1', status: 'completed', recordedAt: '2026-08-11T00:00:00.000Z' } }
      }));
    }
  });
});

async function ready(page) {
  await page.goto('/');
  await page.waitForFunction(() => !('serviceWorker' in navigator) || Boolean(navigator.serviceWorker.controller));
  await expect(page.locator('#companion-home')).toBeVisible();
}

async function scrollTo(page, top) {
  await page.evaluate(y => globalThis.scrollTo({ top: y, left: 0, behavior: 'instant' }), top);
  await expect.poll(() => page.evaluate(() => Math.round(globalThis.scrollY))).toBe(top);
}

async function scrollY(page) {
  return page.evaluate(() => Math.round(globalThis.scrollY));
}

test('home has no in-app Back; every other section shows a 44 px Back at the top left', async ({ page }) => {
  await ready(page);
  const back = page.locator('[data-action="app-back"]');
  await expect(back).toBeHidden();
  for (const view of ['timeline', 'route', 'emergency', 'help']) {
    await page.locator(`.primary-nav [data-nav="${view}"]`).click();
    await expect(page.locator(`#${view}-view`)).toBeVisible();
    await expect(back).toBeVisible();
    const box = await back.boundingBox();
    const viewport = page.viewportSize();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeLessThan(viewport.width / 3);
    expect(box.y).toBeLessThan(120);
  }
  await page.locator('.primary-nav [data-action="home"]').click();
  await expect(back).toBeHidden();
});

test('in-app Back and browser Back return to the previous view and scroll position', async ({ page }) => {
  await ready(page);
  await page.locator('.primary-nav [data-nav="timeline"]').click();
  await expect(page.locator('#timeline-view')).toBeVisible();
  const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - globalThis.innerHeight);
  const target = Math.min(400, Math.max(0, Math.floor(maxScroll)));
  await scrollTo(page, target);

  await page.locator('.primary-nav [data-nav="route"]').click();
  await expect(page.locator('#route-view')).toBeVisible();
  await page.locator('[data-action="app-back"]').click();
  await expect(page.locator('#timeline-view')).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(target);

  await page.locator('.primary-nav [data-nav="emergency"]').click();
  await expect(page.locator('#emergency-view')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#timeline-view')).toBeVisible();
  await expect.poll(() => scrollY(page)).toBe(target);

  await page.goForward();
  await expect(page.locator('#emergency-view')).toBeVisible();

  await page.goBack();
  await page.goBack();
  await expect(page.locator('#companion-home')).toBeVisible();
  await expect(page.locator('[data-action="app-back"]')).toBeHidden();
  expect(new URL(page.url()).pathname).toBe('/');
});

test('Back from a document returns to Home at the cards the user opened it from', async ({ page }) => {
  await ready(page);
  const open = page.locator('[data-action="open-artifact"]').first();
  await open.scrollIntoViewIfNeeded();
  const before = await scrollY(page);
  await open.click();
  await expect(page.locator('#artifact-view')).toBeVisible();
  await expect(page.locator('[data-action="app-back"]')).toBeHidden();
  await page.locator('[data-action="back-to-companion"]').click();
  await expect(page.locator('#companion-home')).toBeVisible();
  await expect(page.locator('#artifact-view')).toBeHidden();
  await expect.poll(() => scrollY(page)).toBe(before);
  expect(new URL(page.url()).hash).toBe('');
});

test('reloading on a section opens Home and Back still stays inside the app history', async ({ page }) => {
  await ready(page);
  await page.locator('.primary-nav [data-nav="help"]').click();
  await expect(page.locator('#help-view')).toBeVisible();
  await page.reload();
  await expect(page.locator('#companion-home')).toBeVisible();
  await expect(page.locator('[data-action="app-back"]')).toBeHidden();
  await page.goBack();
  await expect(page.locator('#companion-home')).toBeVisible();
});

test('footer build stamp shows the build the active service worker is serving', async ({ page }) => {
  await ready(page);
  const release = JSON.parse(readFileSync(new URL('../release.json', import.meta.url), 'utf8'));
  const expected = `Version ${release.companion_version} · Build ${release.offline_bundle_content_sha256.slice(0, 12)}`;
  const stamp = page.locator('#provenance .build-stamp');
  await expect(stamp).toBeVisible();
  await expect(stamp).toHaveText(expected);
  const box = await stamp.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
});

test('browser Back with the QR dialog open closes the dialog and keeps the view and history', async ({ page }) => {
  await ready(page);
  await page.locator('.primary-nav [data-nav="timeline"]').click();
  await page.locator('.primary-nav [data-nav="route"]').click();
  await expect(page.locator('#route-view')).toBeVisible();
  const opener = page.locator('[data-action="show-qr"]:visible').first();
  await opener.click();
  const overlay = page.locator('#companion-qr-overlay');
  await expect(overlay).toBeVisible();
  await page.goBack();
  await expect(overlay).toBeHidden();
  await expect(page.locator('#route-view')).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.mgcView)).toBe('route');
  await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.action || '')).toBe('show-qr');
  await page.waitForTimeout(200);
  await page.goBack();
  await expect(page.locator('#timeline-view')).toBeVisible();
});

test('browser Back with the onboarding dialog open closes it without changing the view', async ({ page }) => {
  await ready(page);
  await page.locator('.primary-nav [data-nav="emergency"]').click();
  await page.locator('.primary-nav [data-nav="help"]').click();
  await expect(page.locator('#help-view')).toBeVisible();
  const replay = page.locator('[data-action="replay-tutorial"]');
  await replay.scrollIntoViewIfNeeded();
  await replay.click();
  await expect(page.locator('#companion-onboarding')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#companion-onboarding')).toBeHidden();
  await expect(page.locator('#help-view')).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.mgcView)).toBe('help');
  await page.waitForTimeout(200);
  await page.goBack();
  await expect(page.locator('#emergency-view')).toBeVisible();
});

test('180 px Home Screen icon is linked and served locally', async ({ page, request }) => {
  await ready(page);
  const href = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect(href).toBe('./icons/apple-touch-icon.png');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('sizes', '180x180');
  const response = await request.get('/icons/apple-touch-icon.png');
  expect(response.status()).toBe(200);
  const bytes = await response.body();
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  expect(bytes.readUInt32BE(16)).toBe(180);
  expect(bytes.readUInt32BE(20)).toBe(180);
});

test('no sideways overflow in the header with the Back control visible', async ({ page }) => {
  await ready(page);
  for (const view of ['timeline', 'emergency']) {
    await page.locator(`.primary-nav [data-nav="${view}"]`).click();
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      header: document.querySelector('.app-header').scrollWidth - document.querySelector('.app-header').clientWidth
    }));
    expect(overflow.doc).toBeLessThanOrEqual(0);
    expect(overflow.header).toBeLessThanOrEqual(0);
  }
});
