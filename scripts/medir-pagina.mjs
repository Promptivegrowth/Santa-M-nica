#!/usr/bin/env node
/* Mide cuánto tarda en cargar una pantalla, con sesión de Gerencia.
   Uso: BASE_URL=http://localhost:3108 node scripts/medir-pagina.mjs /ruta [/otra…] */
import { chromium } from 'playwright';
import './db.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const navegador = await chromium.launch({ channel: 'chrome' });
const pagina = await navegador.newPage();
pagina.on('pageerror', (e) => console.log('   error:', e.message));
await pagina.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await pagina.fill('input[type="email"]', 'gerencia@santamonica.pe');
await pagina.fill('input[type="password"]', process.env.CLAVE_DEMO ?? '');
await Promise.all([pagina.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 }), pagina.click('button[type="submit"]')]);
for (const ruta of process.argv.slice(2)) {
  const t = Date.now();
  await pagina.goto(`${BASE}${ruta}`, { waitUntil: 'load', timeout: 120000 });
  console.log(`${ruta}  ${Date.now() - t} ms  ·  ${(await pagina.locator('h1').first().innerText().catch(() => '?'))}`);
}
await navegador.close();
