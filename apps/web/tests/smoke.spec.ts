import { expect, test } from '@playwright/test';

test('Geolysis WebGIS online mode smoke test', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  await page.goto('/');
  await expect(page.getByText('Region overview')).toBeVisible();
  await expect(page.getByText('Synthetic data')).toBeVisible();
  await expect(page.locator('#banner')).toContainText('Reconciled · 238 parcels', { timeout: 15_000 });

  // No horizontal scroll at 1440x900
  const hasHorizOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(hasHorizOverflow).toBeFalsy();

  // Search parcel ID with '/' shortcut
  await page.keyboard.press('/');
  await page.locator('#q').fill('KH-0142');
  await expect(page.locator('#sugg')).toBeVisible();
  await page.keyboard.press('Enter');

  // Parcel detail view opens
  await expect(page.getByRole('heading', { name: 'Primary issue' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recommended action' })).toBeVisible();

  // Back to overview
  await page.getByLabel('Back to overview').click();
  await expect(page.getByText('Region overview')).toBeVisible();

  // Engine tuning live preview
  await page.locator('#tune-w1').fill('0.65');
  await page.locator('#tune-w1').dispatchEvent('change');
  await expect(page.getByText('Preview', { exact: true })).toBeVisible();
  await page.getByText('Reset to PRD defaults').click();

  // Guided tour
  await page.locator('#btnTour').click();
  await expect(page.locator('#tourcap')).toBeVisible();
  await page.locator('#tcNext').click();
  await page.locator('#tcExit').click();

  // Apply 3 sync batches: Red count 23 -> 17 -> 12 -> 6
  await expect(page.locator('#legend')).toContainText('23');
  await page.locator('#btnSync').click();
  await expect(page.locator('#legend')).toContainText('17', { timeout: 10_000 });
  await page.locator('#btnSync').click();
  await expect(page.locator('#legend')).toContainText('12', { timeout: 10_000 });
  await page.locator('#btnSync').click();
  await expect(page.locator('#legend')).toContainText('6', { timeout: 10_000 });

  expect(consoleErrors).toEqual([]);
});

test('Geolysis Offline Demo Mode works with API unreachable', async ({ page }) => {
  await page.route('**/api/**', (route) => route.abort('failed'));
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  await page.goto('/');
  await expect(page.getByText('Demo mode')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#banner')).toContainText('Reconciled · 238 parcels');
  await expect(page.locator('#legend')).toContainText('23');

  // Batch progression in offline Demo Mode: 23 -> 17 -> 12 -> 6
  await page.locator('#btnSync').click();
  await expect(page.locator('#legend')).toContainText('17', { timeout: 10_000 });
  await page.locator('#btnSync').click();
  await expect(page.locator('#legend')).toContainText('12', { timeout: 10_000 });
  await page.locator('#btnSync').click();
  await expect(page.locator('#legend')).toContainText('6', { timeout: 10_000 });

  expect(consoleErrors).toEqual([]);
});
