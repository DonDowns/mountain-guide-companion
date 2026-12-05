import { expect, test as base } from '@playwright/test';

// Audit (PCT #125, audit item 1): dialogs must sit above the sticky header and objective bar,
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

// The entry the page is on: its URL and its full state (view, depth and entry key).
async function historySnapshot(page) {
  return page.evaluate(() => ({ href: location.href, state: JSON.stringify(history.state) }));
}

// After a dialog closes by its own X: the page is back on the very entry it was opened over, history grew
// by at most the dialog's own (now forward, self-skipping) entry, Forward does not reopen the dialog or move,
// and one Back lands on the entry before (no dead Back press).
async function expectHistoryUnchanged(page, before, beforeLength, overlay, view) {
  await expect.poll(() => historySnapshot(page)).toEqual(before);
  const length = await page.evaluate(() => history.length);
  expect(length - beforeLength, 'history entries added by opening and closing the dialog').toBeLessThanOrEqual(1);
  expect(length - beforeLength).toBeGreaterThanOrEqual(0);
  await page.waitForTimeout(200);
  await page.goForward();
  await page.waitForTimeout(300);
  await expect(overlay).toBeHidden();
  await expect(page.locator(`#${view}-view`)).toBeVisible();
  await expect.poll(() => historySnapshot(page)).toEqual(before);
  await page.goBack();
  await expect(page.locator('#companion-home')).toBeVisible();
  await expect(page.locator(`#${view}-view`)).toBeHidden();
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

// Checked where the control is now: nothing scrolls it into view first.
async function tapClose(page, selector) {
  const box = await hitTest(page, selector);
  expect(box.inViewport, `${selector} fully inside the viewport`).toBe(true);
  expect(box.hits, `${selector} is the top element at its centre (covered by ${box.hitBy})`).toBe(true);
  expect(Math.min(box.width, box.height), `${selector} tap target`).toBeGreaterThanOrEqual(44);
  // A real pointer tap at that point, not a forced click.
  await page.mouse.click(box.x, box.y);
}

// The user-facing label is present, legible in size, unclipped and inside the screen.
async function readable(page, selector) {
  return page.locator(selector).first().evaluate(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return {
      visible: s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0 && r.width > 0,
      label: el.innerText.replace(/\s+/g, ' ').trim(),
      fontPx: parseFloat(s.fontSize),
      clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
      inside: r.left >= 0 && r.right <= innerWidth
    };
  });
}

async function expectUsable(page, selector, label) {
  await expect(page.locator(selector).first()).toBeVisible();
  const state = await readable(page, selector);
  expect(state.visible, `${selector} visible`).toBe(true);
  expect(state.label, `${selector} label`).toMatch(label);
  expect(state.fontPx, `${selector} font size`).toBeGreaterThanOrEqual(12);
  expect(state.clipped, `${selector} label not clipped`).toBe(false);
  expect(state.inside, `${selector} inside the screen`).toBe(true);
  const hit = await hitTest(page, selector);
  expect(hit.hits, `${selector} unobstructed (covered by ${hit.hitBy})`).toBe(true);
  expect(Math.min(hit.width, hit.height), `${selector} tap target`).toBeGreaterThanOrEqual(44);
}

for (const view of ['route', 'help']) {
  test(`QR from ${view}: the top X is visible, unobstructed and tappable; focus returns; the tab and history do not change`, async ({ page }) => {
    await ready(page);
    await page.locator(`.primary-nav [data-nav="${view}"]`).click();
    await expect(page.locator(`#${view}-view`)).toBeVisible();
    // Scroll a little so the sticky header and objective bar are in their stuck position.
    await page.evaluate(() => globalThis.scrollTo({ top: 240, left: 0, behavior: 'instant' }));
    const before = await historySnapshot(page);
    const beforeLength = await page.evaluate(() => history.length);
    const opener = page.locator('[data-action="show-qr"]:visible').first();
    await opener.click();
    const overlay = page.locator('#companion-qr-overlay');
    await expect(overlay).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.action || '')).toBe('dismiss-qr');
    await tapClose(page, '#companion-qr-overlay .qr-close');
    await expect(overlay).toBeHidden();
    await expect(page.locator(`#${view}-view`)).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.action || '')).toBe('show-qr');
    await expectHistoryUnchanged(page, before, beforeLength, overlay, view);
  });
}

test('tour from Help: the top X is visible, unobstructed and tappable; focus returns; the tab and history do not change', async ({ page }) => {
  await ready(page);
  await page.locator('.primary-nav [data-nav="help"]').click();
  await expect(page.locator('#help-view')).toBeVisible();
  const replay = page.locator('[data-action="replay-tutorial"]');
  await replay.scrollIntoViewIfNeeded();
  const before = await historySnapshot(page);
  const beforeLength = await page.evaluate(() => history.length);
  await replay.click();
  const overlay = page.locator('#companion-onboarding');
  await expect(overlay).toBeVisible();
  await tapClose(page, '#companion-onboarding .onboarding-close');
  await expect(overlay).toBeHidden();
  await expect(page.locator('#help-view')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.dataset?.action || '')).toBe('replay-tutorial');
  await expectHistoryUnchanged(page, before, beforeLength, overlay, 'help');
});

test('at phone width the compact header keeps Red Mode and Back readable and working, and Home keeps Share, QR and Setup working', async ({ page }) => {
  test.skip(page.viewportSize().width > 480, 'compact header is the phone layout');
  await page.addInitScript(() => {
    globalThis.__shareInvocations = [];
    navigator.share = async payload => { globalThis.__shareInvocations.push(payload); };
  });
  await ready(page);

  // Home: Share, QR and Setup each readable, unobstructed and tappable...
  const share = '[data-action="share-companion"]:visible';
  const qr = '[data-action="show-qr"]:visible';
  const setup = '[data-action="show-setup"]:visible';
  await expectUsable(page, share, /Share Companion/);
  await expectUsable(page, qr, /Show QR Code/);
  await expectUsable(page, setup, /\S/);

  // ...and each does its job when tapped.
  await page.locator(share).first().click();
  await expect.poll(() => page.evaluate(() => globalThis.__shareInvocations.length)).toBe(1);
  expect(await page.evaluate(() => globalThis.__shareInvocations[0].title)).toBe('Mountain Guide Companion');
  await expect(page.locator('#companion-qr-overlay')).toBeHidden();

  await page.locator(qr).first().click();
  await expect(page.locator('#companion-qr-overlay')).toBeVisible();
  await tapClose(page, '#companion-qr-overlay .qr-close');
  await expect(page.locator('#companion-qr-overlay')).toBeHidden();

  await page.locator(setup).first().click();
  await expect(page.locator('#companion-home')).toBeVisible();
  await expect(page.locator('#install-panel')).toBeVisible();
  await expect.poll(() => page.locator('#install-panel').evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top < innerHeight && r.bottom > 0;
  })).toBe(true);
  await expect.poll(() => page.locator('#install-panel').evaluate(el => el.innerText.trim().length)).toBeGreaterThan(0);

  // An operational view: Back and Red Mode readable, unobstructed and working.
  await page.evaluate(() => globalThis.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
  await page.locator('.primary-nav [data-nav="route"]').click();
  await expect(page.locator('#route-view')).toBeVisible();
  await page.evaluate(() => globalThis.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
  const red = '.app-header [data-action="toggle-red"]';
  const back = '.app-header [data-action="app-back"]';
  await expectUsable(page, red, /Red Mode/);
  await expectUsable(page, back, /Back/);

  await page.locator(red).click();
  await expect(page.locator('html')).toHaveAttribute('data-display', 'red');
  await expect(page.locator(red)).toHaveAttribute('aria-pressed', 'true');
  await expectUsable(page, red, /Red Mode · On/);
  await page.locator(red).click();
  await expect(page.locator('html')).toHaveAttribute('data-display', 'daylight');
  await expect(page.locator(red)).toHaveAttribute('aria-pressed', 'false');

  await page.locator(back).click();
  await expect(page.locator('#route-view')).toBeHidden();
  await expect(page.locator('#companion-home')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

for (const [label, opener, overlaySelector, closeSelector] of [
  ['QR', async page => { await page.locator('.primary-nav [data-nav="route"]').click(); await page.evaluate(() => globalThis.scrollTo({ top: 240, left: 0, behavior: 'instant' })); await page.locator('[data-action="show-qr"]:visible').first().click(); }, '#companion-qr-overlay', '#companion-qr-overlay .qr-close'],
  ['tour', async page => { await page.locator('.primary-nav [data-nav="help"]').click(); const replay = page.locator('[data-action="replay-tutorial"]'); await replay.scrollIntoViewIfNeeded(); await replay.click(); }, '#companion-onboarding', '#companion-onboarding .onboarding-close']
]) {
  for (const height of [null, 520]) test(`${label} dialog is drawn above the sticky header and objective bar${height ? ' on a short screen' : ''}`, async ({ page }) => {
    const { width } = page.viewportSize();
    if (height) await page.setViewportSize({ width, height });
    await ready(page);
    await opener(page);
    const overlay = page.locator(overlaySelector);
    await expect(overlay).toBeVisible();
    // As opened, with nothing scrolled: the X is already on screen and on top.
    const initial = await hitTest(page, closeSelector);
    expect(initial.inViewport, `${closeSelector} on screen as soon as the dialog opens`).toBe(true);
    expect(initial.hits, `${closeSelector} on top as soon as the dialog opens (covered by ${initial.hitBy})`).toBe(true);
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
    await tapClose(page, closeSelector);
    await expect(overlay).toBeHidden();
  });
}
