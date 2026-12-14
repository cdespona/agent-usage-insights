'use strict';
// Browser smoke test for the golden report.html files: the page must render
// without script errors or network requests, keep session text inert, and
// keep its filters working. Skipped when Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { EXPECTED } = require('./support/golden-harness.cjs');

let chromium;
try { ({ chromium } = require('playwright')); } catch { chromium = null; }
const skip = chromium ? false : 'Playwright is not installed (npm install, then npx playwright install chromium).';

async function open(browser, scenario) {
  const file = path.join(EXPECTED, scenario, 'output', 'report.html');
  const url = pathToFileURL(file).href;
  const page = await browser.newPage();
  const problems = [], requests = [];
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) problems.push(`console ${message.type()}: ${message.text()}`); });
  page.on('request', request => { if (request.url() !== url) requests.push(request.url()); });
  await page.goto(url);
  return { page, problems, requests };
}

test('golden HTML reports render offline without errors', { skip }, async t => {
  const browser = await chromium.launch();
  try {
    for (const scenario of ['copilot-new-report', 'copilot-from-insights', 'copilot-ai-review']) {
      await t.test(scenario, async () => {
        const { page, problems, requests } = await open(browser, scenario);
        assert.equal(await page.locator('#title').textContent(), 'billing-service / Copilot usage');
        assert.equal(await page.locator('#cards .card').count(), 4);
        assert.equal(await page.locator('#rows tr').count(), 2);
        assert(await page.locator('#finding-list .finding').count() >= 1);
        assert.deepEqual(problems, []);
        assert.deepEqual(requests, []);
        await page.close();
      });
    }
  } finally { await browser.close(); }
});

test('session text is rendered as text, never executed', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, problems } = await open(browser, 'copilot-new-report');
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.locator('#rows img').count(), 0);
    assert.match(await page.locator('#session-beta').textContent(), /<img src=x onerror="window.__xss=1"><\/script>/);
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }
});

test('search and model filters narrow the session table', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page } = await open(browser, 'copilot-new-report');
    await page.fill('#search', 'billing');
    assert.deepEqual(await page.locator('#rows tr').evaluateAll(rows => rows.map(row => row.id)), ['session-alpha']);
    await page.fill('#search', '');
    await page.selectOption('#model', 'claude-haiku-4.5');
    assert.deepEqual(await page.locator('#rows tr').evaluateAll(rows => rows.map(row => row.id)), ['session-beta']);
  } finally { await browser.close(); }
});
