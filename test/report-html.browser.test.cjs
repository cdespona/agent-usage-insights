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
    const expected = {
      'copilot-new-report': ['Copilot', 2], 'copilot-from-insights': ['Copilot', 2], 'copilot-ai-review': ['Copilot', 2],
      'claude-new-report': ['Claude Code', 1], 'codex-new-report': ['Codex', 2],
      'all-agents-new-report': ['Copilot + Claude Code + Codex', 5], 'all-agents-from-insights': ['Copilot + Claude Code + Codex', 5],
    };
    for (const [scenario, [product, rows]] of Object.entries(expected)) {
      await t.test(scenario, async () => {
        const { page, problems, requests } = await open(browser, scenario);
        assert.equal(await page.locator('#title').textContent(), `billing-service / ${product} usage`);
        assert.equal(await page.title(), `${product} usage overview`);
        assert.equal(await page.locator('#cards .card').count(), 4);
        assert.equal(await page.locator('#rows tr').count(), rows);
        assert.equal(await page.locator('#agents-panel').isVisible(), product.includes('+'));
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

test('combined report splits cost by agent and labels each session', { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const { page, problems } = await open(browser, 'all-agents-new-report');
    assert.deepEqual(await page.locator('#agent-costs .bar-row > span:first-child').allTextContents(), ['Copilot', 'Codex', 'Claude Code']);
    assert.match(await page.locator('#session-alpha td:first-child > small').first().textContent(), /^Copilot · alpha$/);
    assert.match(await page.locator('[id="session-c0ffee00-0000-4000-8000-000000000001"] td:first-child > small').first().textContent(), /^Claude Code · /);
    await page.selectOption('#model', 'unknown');
    assert.equal(await page.locator('#rows tr').count(), 1);
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }
});
