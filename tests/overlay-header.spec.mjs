import { expect, test as base } from '@playwright/test';

// Audit (PCT #125 7430902203): dialogs must sit above the sticky header and objective bar,
// their top X must be visible and tappable, focus must return, and closing must not change tabs;
// at 390 px the compact header must keep Red Mode / Back and Home's Share, QR and Setup usable.

const test = base.extend({
  consoleGate: [async ({ page, baseURL }, use) => {
    const errors = [];
    const allowedOrigin = new URL(baseURL).origin;
    page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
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

// The element actually hit at the centre of a control, after any sticky layer is painted.
async function hitTest(page, selector) {
  return page.locator(selector).first().evaluate(el => {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const inViewport = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
    return { inViewport, hits: Boolean(hit && (hit === el || el.contains(hit))), hitBy: hit ? (hit.id || hit.className || hit.tagName) : null, width: r.width, height: r.height, x, y };
  });
}

async function tapClose(page, selector) {
  const box = await hitTest(page, selector);
  expect(box.inViewport, `${selector} fully inside the viewport`).toBe(true);
  expect(box.hits, `${selector} is the top element at its centre (covered by ${box.hitBy})`).toBe(true);
  expect(Math.min(box.width, box.height), `${selector} tap target`).toBeGreaterThanOrEqual(44);
  // A real pointer tap at that point, not a forced click.
  await page.mouse.click(box.x, box.y);
}

for (const view of ['route', 'help']) {
  test(`QR from ${view}: the top X is visible, unobstructed and tappable; focus returns; the tab does not change`, async ({ page }) => {
    await ready(page);
    await page.locator(`.primary-nav [data-nav="${view}"]`).click();
    await expect(page.locator(`#${view}-view`)).toBeVisible();
    // Scroll a little so the sticky header and objective bar are in their stuck position.
    await page.evaluate(() => globalThis.scrollTo({ top: 240, left: 0, behavior: 'instant' }));
    const opener = page.locator('[data-action="show-qr"]:visible').first();
    await opener.click();
    const overlay = page.locator('#companion-qr-overlay');
    await expect(overlay).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.action || '')).toBe('dismiss-qr');
    await tapClose(page, '#companion-qr-overlay .qr-close');
    await expect(overlay).toBeHidden();
    await expect(page.locator(`#${view}-view`)).toBeVisible();
    await expect.poll(() => page.evaluate(() => history.state?.mgcView)).toBe(view);
    await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.action || '')).toBe('show-qr');
  });
}

test('tour from Help: the top X is visible, unobstructed and tappable; focus returns; the tab does not change', async ({ page }) => {
  await ready(page);
  await page.locator('.primary-nav [data-nav="help"]').click();
  await expect(page.locator('#help-view')).toBeVisible();
  const replay = page.locator('[data-action="replay-tutorial"]');
  await replay.scrollIntoViewIfNeeded();
  await replay.click();
  const overlay = page.locator('#companion-onboarding');
  await expect(overlay).toBeVisible();
  await tapClose(page, '#companion-onboarding .onboarding-close');
  await expect(overlay).toBeHidden();
  await expect(page.locator('#help-view')).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.mgcView)).toBe('help');
  await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.action || '')).toBe('replay-tutorial');
});

test('at phone width the compact header keeps Red Mode and Back readable and usable, and Home keeps Share, QR and Setup', async ({ page }) => {
  test.skip(page.viewportSize().width > 480, 'compact header is the phone layout');
  await ready(page);
  const readable = async selector => page.locator(selector).first().evaluate(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return { visible: s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0, clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1, inside: r.left >= 0 && r.right <= innerWidth };
  });
  // Home: Share, QR and Setup each reachable, readable and tappable.
  for (const action of ['share-companion', 'show-qr', 'show-setup']) {
    const selector = `[data-action="${action}"]:visible`;
    await expect(page.locator(selector).first()).toBeVisible();
    const state = await readable(selector);
    expect(state, `${action} on Home`).toEqual({ visible: true, clipped: false, inside: true });
    const hit = await hitTest(page, selector);
    expect(hit.hits, `${action} unobstructed (covered by ${hit.hitBy})`).toBe(true);
    expect(hit.height, `${action} tap target`).toBeGreaterThanOrEqual(44);
  }
  // An operational view: Back and Red Mode readable and tappable.
  await page.locator('.primary-nav [data-nav="route"]').click();
  await expect(page.locator('#route-view')).toBeVisible();
  await page.evaluate(() => globalThis.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
  for (const selector of ['.app-header [data-action="app-back"]', '.app-header [data-action="toggle-red"]']) {
    await expect(page.locator(selector)).toBeVisible();
    const state = await readable(selector);
    expect(state, selector).toEqual({ visible: true, clipped: false, inside: true });
    const hit = await hitTest(page, selector);
    expect(hit.hits, `${selector} unobstructed (covered by ${hit.hitBy})`).toBe(true);
    expect(Math.min(hit.width, hit.height), `${selector} tap target`).toBeGreaterThanOrEqual(44);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

for (const [label, opener, overlaySelector] of [
  ['QR', async page => { await page.locator('.primary-nav [data-nav="route"]').click(); await page.evaluate(() => globalThis.scrollTo({ top: 240, left: 0, behavior: 'instant' })); await page.locator('[data-action="show-qr"]:visible').first().click(); }, '#companion-qr-overlay'],
  ['tour', async page => { await page.locator('.primary-nav [data-nav="help"]').click(); const replay = page.locator('[data-action="replay-tutorial"]'); await replay.scrollIntoViewIfNeeded(); await replay.click(); }, '#companion-onboarding']
]) {
  for (const height of [null, 520]) test(`${label} dialog is drawn above the sticky header and objective bar${height ? ' on a short screen' : ''}`, async ({ page }) => {
    const { width } = page.viewportSize();
    if (height) await page.setViewportSize({ width, height });
    await ready(page);
    await opener(page);
    const overlay = page.locator(overlaySelector);
    await expect(overlay).toBeVisible();
    // Paint order, not pointer routing: the page behind is inert (taps pass through it), so lift inert
    // for the measurement only and ask what is drawn on top at points across the dialog sheet.
    const covered = await overlay.evaluate(root => {
      const inert = [...document.querySelectorAll('[data-onboarding-inert]')];
      inert.forEach(el => { el.inert = false; });
      const out = [];
      const sheet = root.querySelector('[role="dialog"]').getBoundingClientRect();
      const close = root.querySelector('.qr-close, .onboarding-close').getBoundingClientRect();
      const points = [[close.left + close.width / 2, close.top + close.height / 2]];
      for (let y = Math.max(0, sheet.top) + 4; y < Math.min(innerHeight, sheet.bottom); y += 16) for (const x of [sheet.left + 6, sheet.left + sheet.width / 2, sheet.right - 6]) points.push([x, y]);
      for (const [x, y] of points) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !root.contains(hit)) out.push(`${Math.round(x)},${Math.round(y)}:${hit.closest('header,.objective-context,nav,.toast')?.className || hit.className || hit.tagName}`);
      }
      inert.forEach(el => { el.inert = true; });
      return [...new Set(out.map(item => item.split(':')[1]))].map(layer => `${layer} (${out.filter(item => item.endsWith(':' + layer)).length} points)`);
    });
    expect(covered, 'page layers drawn over the open dialog').toEqual([]);
    const close = overlaySelector === '#companion-qr-overlay' ? '#companion-qr-overlay .qr-close' : '#companion-onboarding .onboarding-close';
    // On a short screen the X may need the dialog scrolled to its top; it must then be reachable and tappable.
    await page.locator(close).scrollIntoViewIfNeeded();
    await tapClose(page, close);
    await expect(overlay).toBeHidden();
  });
}
