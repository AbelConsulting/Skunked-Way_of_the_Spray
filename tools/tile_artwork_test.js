'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const tileNames = [
  'ground_tile', 'ground2_tile', 'ground3_tile',
  'platform_tile', 'platform2_tile', 'platform3_tile',
  'platform4_tile', 'platform5_tile', 'platform6_tile', 'wall_tile'
];

test('all configured tile artwork loads and renders from the offline precache', async () => {
  const loader = fs.readFileSync(path.join(root, 'js', 'spriteLoader.js'), 'utf8');
  for (const name of tileNames) {
    assert.ok(loader.includes(`['${name}', 'assets/sprites/backgrounds/tiles/${name}.svg']`), `missing tile mapping: ${name}`);
  }

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/tile-test') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Tile test</title>');
      return;
    }
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    const mime = { '.js': 'application/javascript', '.html': 'text/html', '.svg': 'image/svg+xml', '.css': 'text/css' };
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' }).end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/tile-test`);
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
    await context.setOffline(true);

    const results = await page.evaluate(async names => {
      return Promise.all(names.map(async name => {
        const image = new Image();
        image.src = `assets/sprites/backgrounds/tiles/${name}.svg?v=offline-test`;
        try {
          await image.decode();
        } catch (error) {
          return { name, error: error.message };
        }
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = ctx.createPattern(image, 'repeat');
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        return { name, width: image.naturalWidth, height: image.naturalHeight, opaque: pixels.every((value, i) => i % 4 !== 3 || value === 255) };
      }));
    }, tileNames);
    for (const result of results) {
      assert.deepEqual(result, { name: result.name, width: 64, height: 64, opaque: true });
    }
    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
