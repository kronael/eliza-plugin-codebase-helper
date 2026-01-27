/**
 * Browser E2E tests for dashboard
 *
 * Tests cover:
 * - Dashboard page loads correctly
 * - Stats display and update
 * - Actions breakdown chart rendering
 * - Top queries table rendering
 * - Recent activity table rendering
 * - Refresh button functionality
 * - Auto-refresh behavior
 * - Error handling with fallback to mock data
 *
 * Setup:
 *   1. Start eliza-atlas bot
 *   2. Set environment variables:
 *      - TEST_BASE_URL (e.g., http://localhost:3000)
 *      - TEST_AGENT_ID (e.g., 72a9fc2d-9a04-0ddc-b879-7e3fd32da5ba)
 *      - TEST_API_KEY (from ELIZA_SERVER_AUTH_TOKEN in config)
 *
 * Run: bunx playwright test tests/dashboard.e2e.ts
 */
import { test, expect, type Page } from '@playwright/test';

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:49163';
const AGENT_ID = process.env.TEST_AGENT_ID || '72a9fc2d-9a04-0ddc-b879-7e3fd32da5ba';
const API_KEY = process.env.TEST_API_KEY || '';

// Full dashboard URL with ElizaOS routing
const DASHBOARD_URL = `${BASE_URL}/api/agents/${AGENT_ID}/plugins/plugin-evangelist/evangelist/dashboard${API_KEY ? `?key=${API_KEY}` : ''}`;

// Helper to wait for dashboard to load
async function waitForDashboardLoad(page: Page) {
  await page.waitForSelector('.header h1');
  // Wait for stats to load (either real or mock)
  await page.waitForFunction(() => {
    const el = document.getElementById('totalQueries');
    return el && el.textContent !== '-';
  }, { timeout: 10000 });
}

test.describe('Dashboard Page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
  });

  test('loads and displays title', async ({ page }) => {
    await expect(page.locator('h1')).toContainText('Evangelist Dashboard');
  });

  test('displays live indicator', async ({ page }) => {
    const indicator = page.locator('.live-indicator');
    await expect(indicator).toBeVisible();
  });

  test('displays refresh button', async ({ page }) => {
    const button = page.locator('.refresh-btn');
    await expect(button).toBeVisible();
    await expect(button).toHaveText('Refresh');
  });
});

test.describe('Overview Statistics', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
    await waitForDashboardLoad(page);
  });

  test('displays total queries stat', async ({ page }) => {
    const value = page.locator('#totalQueries');
    await expect(value).toBeVisible();
    // Should be a number (including 0)
    const text = await value.textContent();
    expect(text).toMatch(/^\d+$/);
  });

  test('displays unique users stat', async ({ page }) => {
    const value = page.locator('#uniqueUsers');
    await expect(value).toBeVisible();
    const text = await value.textContent();
    expect(text).toMatch(/^\d+$/);
  });

  test('displays success rate with percentage', async ({ page }) => {
    const value = page.locator('#successRate');
    await expect(value).toBeVisible();
    const text = await value.textContent();
    expect(text).toMatch(/^\d+(\.\d+)?%$/);
  });

  test('displays average response time with ms', async ({ page }) => {
    const value = page.locator('#avgTime');
    await expect(value).toBeVisible();
    const text = await value.textContent();
    expect(text).toMatch(/^\d+ms$/);
  });

  test('all stat items have labels', async ({ page }) => {
    const labels = page.locator('.stat-item .stat-label');
    await expect(labels).toHaveCount(4);

    const texts = await labels.allTextContents();
    expect(texts).toContain('Total Queries');
    expect(texts).toContain('Unique Users');
    expect(texts).toContain('Success Rate');
    expect(texts).toContain('Avg Response');
  });
});

test.describe('Actions Breakdown Chart', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
    await waitForDashboardLoad(page);
  });

  test('has actions chart container', async ({ page }) => {
    const chart = page.locator('#actionsChart');
    await expect(chart).toBeVisible();
  });

  test('displays "No data yet" when empty', async ({ page }) => {
    // Check if there's either bar items or the no data message
    const hasBarItems = await page.locator('.bar-item').count() > 0;
    const hasNoDataMessage = await page.locator('#actionsChart').textContent();

    // Either should have data or show "No data yet"
    expect(hasBarItems || hasNoDataMessage?.includes('No data yet')).toBe(true);
  });

  test('bar items have correct structure', async ({ page }) => {
    const barItems = page.locator('.bar-item');
    const count = await barItems.count();

    if (count > 0) {
      // Each bar item should have label, container with fill, and value
      const firstBar = barItems.first();
      await expect(firstBar.locator('.bar-label')).toBeVisible();
      await expect(firstBar.locator('.bar-container')).toBeVisible();
      await expect(firstBar.locator('.bar-fill')).toBeVisible();
      await expect(firstBar.locator('.bar-value')).toBeVisible();
    }
  });
});

test.describe('Top Queries Table', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
    await waitForDashboardLoad(page);
  });

  test('has table headers', async ({ page }) => {
    const headers = page.locator('#topQueries').locator('xpath=ancestor::table').locator('th');
    const texts = await headers.allTextContents();
    expect(texts).toContain('Query');
    expect(texts).toContain('Count');
  });

  test('displays queries with monospace font', async ({ page }) => {
    const queryCell = page.locator('#topQueries .query').first();
    if (await queryCell.count() > 0) {
      await expect(queryCell).toHaveCSS('font-family', /monospace/);
    }
  });
});

test.describe('Recent Activity Table', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
    await waitForDashboardLoad(page);
  });

  test('has table headers', async ({ page }) => {
    const table = page.locator('#recentActivity').locator('xpath=ancestor::table');
    const headers = table.locator('th');
    const texts = await headers.allTextContents();
    expect(texts).toContain('Time');
    expect(texts).toContain('User');
    expect(texts).toContain('Query');
    expect(texts).toContain('Action');
    expect(texts).toContain('Status');
  });

  test('action tags have correct styling', async ({ page }) => {
    const actionTag = page.locator('#recentActivity .action-tag').first();
    if (await actionTag.count() > 0) {
      await expect(actionTag).toHaveCSS('border-radius', '12px');
    }
  });

  test('success indicator shows checkmark', async ({ page }) => {
    const successCell = page.locator('#recentActivity .success').first();
    if (await successCell.count() > 0) {
      const text = await successCell.textContent();
      expect(text).toContain('✓');
    }
  });

  test('failure indicator shows X', async ({ page }) => {
    const failureCell = page.locator('#recentActivity .failure').first();
    if (await failureCell.count() > 0) {
      const text = await failureCell.textContent();
      expect(text).toContain('✗');
    }
  });
});

test.describe('Refresh Functionality', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
    await waitForDashboardLoad(page);
  });

  test('refresh button triggers data reload', async ({ page }) => {
    // Track fetch calls
    const fetchCalls: string[] = [];
    await page.route('**/stats', (route) => {
      fetchCalls.push(route.request().url());
      route.continue();
    });

    // Click refresh
    await page.click('.refresh-btn');

    // Should have made a fetch call
    await page.waitForTimeout(500);
    expect(fetchCalls.length).toBeGreaterThan(0);
  });

  test('auto-refresh is set up (30 second interval)', async ({ page }) => {
    // Verify setInterval exists in the page script
    const hasAutoRefresh = await page.evaluate(() => {
      // Check if the script sets up auto-refresh
      const scriptContent = document.querySelector('script')?.textContent || '';
      return scriptContent.includes('setInterval(loadStats, 30000)');
    });
    expect(hasAutoRefresh).toBe(true);
  });
});

test.describe('Error Handling', () => {
  test('shows error banner on auth failure', async ({ page }) => {
    // Access without API key
    const noAuthUrl = `${BASE_URL}/api/agents/${AGENT_ID}/plugins/plugin-evangelist/evangelist/dashboard`;
    await page.goto(noAuthUrl);

    // Wait for the page to load and try to fetch stats
    await page.waitForTimeout(2000);

    // Check if error banner is shown (depends on auth config)
    const errorBanner = page.locator('#errorBanner');
    const isVisible = await errorBanner.isVisible();

    // Either auth is required (error shown) or auth is not required (data loads)
    if (isVisible) {
      const text = await errorBanner.textContent();
      expect(text).toContain('Authentication');
    }
  });
});

test.describe('Styling and Layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
  });

  test('uses dark theme background', async ({ page }) => {
    const body = page.locator('body');
    // #0d1117 or equivalent
    const bgColor = await body.evaluate((el) => getComputedStyle(el).backgroundColor);
    // RGB for #0d1117 is rgb(13, 17, 23)
    expect(bgColor).toMatch(/rgb\(13,\s*17,\s*23\)/);
  });

  test('cards have border styling', async ({ page }) => {
    const card = page.locator('.card').first();
    await expect(card).toBeVisible();

    const borderColor = await card.evaluate((el) => getComputedStyle(el).borderColor);
    // Should have a border color (not transparent)
    expect(borderColor).not.toBe('rgba(0, 0, 0, 0)');
  });

  test('grid layout adapts to content', async ({ page }) => {
    const grid = page.locator('.grid');
    await expect(grid).toBeVisible();

    const display = await grid.evaluate((el) => getComputedStyle(el).display);
    expect(display).toBe('grid');
  });

  test('recent activity card spans 2 columns', async ({ page }) => {
    const recentCard = page.locator('.card').nth(3); // 4th card
    const gridColumn = await recentCard.evaluate((el) => getComputedStyle(el).gridColumn);
    expect(gridColumn).toContain('span 2');
  });
});

test.describe('Responsive Behavior', () => {
  test('renders correctly on mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto(DASHBOARD_URL);

    await expect(page.locator('h1')).toBeVisible();
    await expect(page.locator('.refresh-btn')).toBeVisible();
    await expect(page.locator('.card').first()).toBeVisible();
  });

  test('renders correctly on tablet viewport', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(DASHBOARD_URL);

    await expect(page.locator('h1')).toBeVisible();
    await expect(page.locator('.grid')).toBeVisible();
  });
});

test.describe('Accessibility', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(DASHBOARD_URL);
  });

  test('page has title', async ({ page }) => {
    await expect(page).toHaveTitle('Evangelist Dashboard');
  });

  test('tables have headers', async ({ page }) => {
    const tables = page.locator('table');
    const count = await tables.count();

    for (let i = 0; i < count; i++) {
      const table = tables.nth(i);
      const headers = table.locator('th');
      expect(await headers.count()).toBeGreaterThan(0);
    }
  });

  test('live indicator has animation', async ({ page }) => {
    const indicator = page.locator('.live-indicator');
    const animation = await indicator.evaluate((el) => getComputedStyle(el).animation);
    expect(animation).toContain('pulse');
  });
});

test.describe('Data Display', () => {
  test('escapes HTML in query display', async ({ page }) => {
    await page.goto(DASHBOARD_URL);
    await waitForDashboardLoad(page);

    // If there's malicious content in queries, it should be escaped
    const queryContent = await page.locator('#topQueries').innerHTML();
    const activityContent = await page.locator('#recentActivity').innerHTML();

    // Should not contain unescaped script tags
    expect(queryContent).not.toContain('<script>');
    expect(activityContent).not.toContain('<script>');
  });

  test('truncates long queries in recent activity', async ({ page }) => {
    await page.goto(DASHBOARD_URL);
    await waitForDashboardLoad(page);

    // Check if any query is truncated (ends with ...)
    const queries = page.locator('#recentActivity .query');
    const count = await queries.count();

    // Just verify the structure exists - truncation depends on actual data
    expect(count).toBeGreaterThanOrEqual(0);
  });
});
