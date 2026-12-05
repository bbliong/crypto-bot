import { chromium } from 'playwright';

async function testPlaywrightPage() {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
  const ctx = browser.contexts()[0];
  const pages = ctx.pages();
  const page = pages.find(p => p.url().includes('gmgn.ai'));
  if (!page) {
    console.log('No GMGN page found');
    await browser.close();
    return;
  }

  const mint = 'Goh4ZhFavJoGEr2reYTUowARLdbLyLBjX63mbiZHRcSv';
  const t0 = performance.now();
  const res = await page.evaluate(async (m) => {
    try {
      const r = await fetch('/api/v1/token_stat/sol/' + m);
      const json = await r.json();
      return json.data;
    } catch (e) {
      return { error: e.message };
    }
  }, mint);
  const dur = performance.now() - t0;
  console.log(`Playwright page.evaluate latency: ${dur.toFixed(1)} ms`);
  console.log('Bundler rate:', res?.top_bundler_trader_percentage);
  await browser.close();
}

testPlaywrightPage().catch(console.error);
