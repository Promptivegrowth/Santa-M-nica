#!/usr/bin/env node
/**
 *  Motivo «Duplicidad de registro» en Ajustes de stock (Dany 03/12). Solo lectura.
 *     BASE_URL=https://santa-monica-lemon.vercel.app node scripts/probar-motivo-duplicidad.mjs
 */
import { chromium } from 'playwright';
import './db.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const navegador = await chromium.launch({ channel: 'chrome' });
const pagina = await navegador.newPage();
await pagina.goto(`${BASE}/login`);
await pagina.fill('input[type="email"]', 'gerencia@santamonica.pe');
await pagina.fill('input[type="password"]', process.env.CLAVE_DEMO ?? '');
await Promise.all([pagina.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 }), pagina.click('button[type="submit"]')]);

let fallas = 0;
const revisar = (ok, texto) => { console.log(`${ok ? '✓' : '✗'} ${texto}`); if (!ok) fallas++; };

for (const tipo of ['Ajuste que resta', 'Ajuste que suma', 'Merma']) {
  await pagina.goto(`${BASE}/almacenes/ajustes/nuevo`, { waitUntil: 'load' });
  await pagina.locator('h1').first().waitFor();
  await pagina.getByRole('radio', { name: new RegExp('^' + tipo) }).check();
  const opciones = await pagina.locator('select[name="motivo"] option').allTextContents();
  const esta = opciones.some((o) => o.includes('Duplicidad de registro'));
  revisar(tipo === 'Merma' ? !esta : esta, `${tipo}: ${esta ? 'aparece' : 'no aparece'} «Duplicidad de registro» (${opciones.length - 1} motivos)`);
}
await navegador.close();
process.exit(fallas ? 1 : 0);
