const { test, expect } = require('@playwright/test');
const { readFileSync } = require('fs');
const { join } = require('path');

const readWeb = file => readFileSync(join(__dirname, '../../web', file), 'utf8');

// Date-only values must agree with the picker even west of UTC.
test.use({ timezoneId: 'America/New_York' });

// Use each real toolbar, filter panel, and shared data loader without CDNs.
// The graph mock needs only element replacement and counts for these tests.
async function loadExplorer(page, mobile, initialSource = 'live') {
  const shell = readWeb(mobile ? 'mobile/index.html' : 'index.html')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>|<link\b[^>]*>/g, '');
  await page.setViewportSize({ width: mobile ? 320 : 1024, height: 800 });
  await page.route('https://explorer.test/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/')) return route.fulfill({ contentType: 'text/html', body: shell });
    if (path.startsWith('/data/graphs/live/film/')) {
      return route.fulfill({ json: { meta: { nodeCount: 1 }, elements: {
        nodes: [{ data: { id: 'studio', type: 'Studio' } }], edges: []
      } } });
    }
    if (path.startsWith('/data/graphs/') || path.startsWith('/data/sample/')) {
      return route.fulfill({ contentType: 'application/json', body: readWeb(path.slice(1)) });
    }
    return route.abort();
  });
  await page.goto('https://explorer.test/' + (mobile ? 'mobile/' : '') +
    (initialSource === 'tour-sample' ? '?domain=film&sample=1&tour=1' : ''));
  for (const file of ['css/tokens.css', 'css/reset.css', 'css/base.css', 'css/utilities.css',
    'css/components/button.css', 'css/components/sample-switch.css',
    ...(mobile ? ['mobile/css/mobile.css'] : ['css/components/toolbar.css', 'css/components/panel.css'])]) {
    await page.addStyleTag({ content: readWeb(file) });
  }
  for (const file of ['utils', 'graph', 'filter', 'data-source']) {
    await page.addScriptTag({ content: readWeb('js/' + file + '.js') });
  }
  await page.addScriptTag({ content: `
    const prefersReducedMotion = true;
    const nodes = [];
    const cy = {
      nodes: () => nodes, resize() {},
      add(items) { nodes.push(...items.filter(item => item.group === 'nodes')); },
      elements() { return { remove() { nodes.length = 0; } }; }
    };
    const AppState = {
      cy, dataRoot: '${mobile ? '../data' : 'data'}', domain: 'film',
      dataSource: '${initialSource}', currentTier: 'medium', currentView: 'trending',
      anchorDate: '2026-09-15', activePresetDays: 30, domainConfig: ${readWeb('data/domains/film.json')}
    };
    document.title = '${mobile ? 'Film Trends' : 'Film & Indie Cinema Trend Graph'}';
    AppState.filter = new GraphFilter(cy);
    AppState.filter.apply = () => {};
    function clearSearch() {}
    function layoutGraphView() {}
    function populateTypeFilters() {}
    function updateStatsDisplay() {}
    initializeDataSource();
  ` });
}

for (const mobile of [false, true]) {
  test.describe(mobile ? 'Mobile samples' : 'Desktop samples', () => {
    test('toolbar and Filters stay in sync across tiers, views, and the return to live data', async ({ page }) => {
      await loadExplorer(page, mobile);
      const toggle = page.getByRole('switch', { name: 'Sample data' });
      const heading = page.locator('.app-title');
      const liveTitle = await heading.innerText();
      await expect(toggle).toBeInViewport();
      await expect(toggle).not.toBeChecked();
      const target = await toggle.boundingBox();
      expect(target.height).toBeGreaterThanOrEqual(mobile ? 48 : 44);
      expect(target.width).toBeGreaterThanOrEqual(44);
      await toggle.press('Space');
      await expect(toggle).toBeChecked();
      await expect(heading).toHaveText('Medium sample');
      expect(await heading.evaluate(el =>
        el.getBoundingClientRect().top >= 0 &&
        el.getBoundingClientRect().bottom <= el.closest('header').getBoundingClientRect().bottom
      )).toBe(true);
      await expect(page.locator('input[value=sample]')).toBeChecked();
      await expect(page.locator('input[value=medium]')).toBeChecked();
      expect(await page.evaluate(() => cy.nodes().length)).toBe(37);
      expect(await page.evaluate(() => AppState.filter.getState().types.has('Model'))).toBe(true);
      await page.evaluate(() => switchView('claims'));
      expect(await page.evaluate(() => cy.nodes().length)).toBe(136);
      await expect(toggle).toBeChecked();
      await page.evaluate(() => document.querySelector('input[value=large]').click());
      await expect(heading).toHaveText('Large sample');
      await expect(page.locator('input[value=stress]')).toHaveCount(mobile ? 0 : 1);
      await toggle.click();
      await expect(heading).toHaveText(liveTitle);
      await expect(toggle).not.toBeChecked();
      await expect(page.locator('input[value=live]')).toBeChecked();
      await expect(page.locator('#date-anchor')).toHaveValue('2026-09-15');
      expect(await page.evaluate(() => AppState.filter.getState().types.has('Studio'))).toBe(true);
      await page.evaluate(() => document.querySelector('input[value=sample]').click());
      await expect(heading).toHaveText('Large sample');
      await expect(toggle).toBeChecked();
    });

    test('live and sample selections survive round trips independently', async ({ page }) => {
      await loadExplorer(page, mobile);
      const toggle = page.getByRole('switch');
      await page.evaluate(() => {
        AppState.activePresetDays = null;
        AppState.filter.toggleType('Studio', false);
        AppState.filter.toggleKind('hypothesis', true);
        AppState.filter.setMinConfidence(0.65);
        applyDateFilterFromAnchor();
      });
      const checkPreset = async days => {
        const buttons = page.locator('.date-presets button.active');
        await expect(buttons).toHaveCount(mobile ? 2 : 1);
        for (const button of await buttons.all()) await expect(button).toHaveAttribute('data-days', days);
      };
      await toggle.click();
      await expect(toggle).toBeChecked();
      await checkPreset('30');
      if (!mobile) {
        await expect(page.locator('#date-range-info')).toHaveText('Dec 26, 2025 – Jan 25, 2026 (snapshot)');
      }
      await expect(page.locator('#filter-confidence')).toHaveValue('30');
      await expect(page.locator('[data-kind=hypothesis]')).not.toBeChecked();
      await page.evaluate(() => {
        AppState.activePresetDays = 7;
        AppState.anchorDate = '2026-01-20';
        AppState.filter.toggleKind('asserted', false);
        AppState.filter.toggleType('Model', false);
        AppState.filter.setMinConfidence(1);
        applyDateFilterFromAnchor();
      });
      await toggle.click();
      await expect(toggle).not.toBeChecked();
      await checkPreset('all');
      if (!mobile) await expect(page.locator('#date-range-info')).toHaveText('All dates');
      await expect(page.locator('#date-anchor')).toHaveValue('2026-09-15');
      await expect(page.locator('#filter-confidence')).toHaveValue('65');
      await expect(page.locator('[data-kind=asserted]')).toBeChecked();
      await expect(page.locator('[data-kind=hypothesis]')).toBeChecked();
      expect(await page.evaluate(() => {
        const { types, dateStart, dateEnd } = AppState.filter.getState();
        return [types.has('Studio'), dateStart, dateEnd];
      })).toEqual([false, null, null]);

      await toggle.click();
      await expect(toggle).toBeChecked();
      await checkPreset('7');
      await expect(page.locator('#date-anchor')).toHaveValue('2026-01-20');
      if (!mobile) {
        await expect(page.locator('#date-range-info')).toHaveText('Jan 13, 2026 – Jan 20, 2026 (snapshot)');
      }
      await expect(page.locator('#confidence-value')).toHaveText('100%');
      await expect(page.locator('[data-kind=asserted]')).not.toBeChecked();
      expect(await page.evaluate(() => {
        const { types, dateStart, dateEnd } = AppState.filter.getState();
        return [types.has('Model'), dateStart, dateEnd];
      })).toEqual([false, '2026-01-13', '2026-01-20']);
    });

    test('failed loads keep the displayed graph and its source label', async ({ page }) => {
      await loadExplorer(page, mobile);
      const toggle = page.getByRole('switch');
      await toggle.click();
      await expect(toggle).toBeChecked();
      await page.evaluate(() => AppState.filter.setMinConfidence(0.8));
      await page.route('**/graphs/live/**', route => route.fulfill({ status: 503 }));
      await page.evaluate(() => document.querySelector('input[value=live]').click());
      await expect(page.locator('.warning-banner')).toContainText('live data');
      await expect(toggle).toBeChecked();
      await expect(toggle).toBeEnabled();
      await expect(page.locator('input[value=sample]')).toBeChecked();
      await expect(page.locator('.app-title')).toHaveText('Medium sample');
      expect(await page.evaluate(() => cy.nodes().length)).toBe(37);
      expect(await page.evaluate(() => AppState.filter.getState().minConfidence)).toBe(0.8);
    });
  });
}

test('Help uses the domain color for Model without a fixed color name', async ({ page }) => {
  await loadExplorer(page, false);
  await page.addStyleTag({ content: readWeb('css/components/help-panel.css') });
  await page.addStyleTag({ content: readWeb('css/graph/cytoscape.css') });
  await page.addScriptTag({ content: readWeb('help/content.js') });
  await page.addScriptTag({ content: readWeb('js/help.js') });
  await page.evaluate(() => {
    populateHelpContent();
    document.getElementById('help-panel').classList.remove('hidden');
  });
  // The minimap shares this corner with the scrollable Help dialog.
  await expect.poll(() => page.evaluate(() => {
    const rect = document.getElementById('cy-navigator').getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return document.getElementById('help-panel').contains(hit);
  })).toBe(true);
  await expect(page.locator('#help-quick-start')).toContainText('Colors vary by domain');
  await expect(page.locator('#help-quick-start')).not.toContainText(/violet/i);
  const row = page.locator('#help-topic-reading .color-item').filter({ hasText: /\bModel\b/ });
  await expect(row).not.toContainText(/violet/i);
  for (const domain of ['semiconductors', 'ai']) {
    const { typeColors } = JSON.parse(readWeb('data/domains/' + domain + '.json'));
    const expected = await page.evaluate(color => {
      document.documentElement.style.setProperty('--color-model', color);
      const el = document.createElement('span');
      el.style.backgroundColor = color;
      return el.style.backgroundColor;
    }, typeColors.Model);
    await expect(row.locator('.color-swatch')).toHaveCSS('background-color', expected);
  }
});

test('mobile AI fallback identifies the loaded sample and its size', async ({ page }) => {
  await loadExplorer(page, true);
  await page.route('**/graphs/live/**', route => route.fulfill({ status: 503 }));
  await page.evaluate(async () => {
    AppState.domain = 'ai';
    const data = await loadInitialGraph({ fallbackToSample: true });
    addElements(cy, data.elements);
    syncDataSource();
  });
  await expect(page.getByRole('switch')).toBeChecked();
  await expect(page.locator('.app-title')).toHaveText('Medium sample');
  await expect(page.locator('input[value=medium]')).toBeChecked();
  expect(await page.evaluate(() => cy.nodes().length)).toBe(37);
});

test('the tour sample is labeled separately and returning to live clears tour flags', async ({ page }) => {
  await loadExplorer(page, false, 'tour-sample');
  expect(await page.evaluate(async () => (await loadInitialGraph()).meta.isSample)).toBe(true);
  const toggle = page.getByRole('switch');
  await expect(toggle).toBeChecked();
  await expect(page.locator('.app-title')).toHaveText('Tour sample');
  await expect(page.locator('input[name=sample-tier]:checked')).toHaveCount(0);
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page).toHaveURL('https://explorer.test/?domain=film');
});
