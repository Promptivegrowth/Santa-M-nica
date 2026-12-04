#!/usr/bin/env node
/**
 *  Calidad: las tarjetas de arriba son segmentadores (Oliver 04/12). Solo lectura.
 *  Cada tarjeta, al pulsarla, deja el cuadro «Producto» con SUS pallets y el
 *  total del cuadro tiene que ser la cifra de la tarjeta. Pulsarla otra vez
 *  quita el filtro.
 *     BASE_URL=http://localhost:3108 node scripts/probar-calidad-segmentos.mjs
 */
import { chromium } from 'playwright';
import './db.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
let fallas = 0;
const revisar = (ok, texto) => { console.log(`${ok ? '✓' : '✗'} ${texto}`); if (!ok) fallas++; };

const navegador = await chromium.launch({ channel: 'chrome' });
const pagina = await navegador.newPage({ viewport: { width: 1440, height: 900 } });
const errores = [];
pagina.on('pageerror', (e) => errores.push(e.message));
await pagina.goto(`${BASE}/login`);
await pagina.fill('input[type="email"]', 'gerencia@santamonica.pe');
await pagina.fill('input[type="password"]', process.env.CLAVE_DEMO ?? '');
await Promise.all([pagina.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 }), pagina.click('button[type="submit"]')]);

const ir = async (ruta) => { await pagina.goto(`${BASE}${ruta}`, { waitUntil: 'load' }); await pagina.locator('h1').first().waitFor(); };
const tarjeta = (t) => pagina.locator('a.kpi-enlace', { hasText: t });
const cifra = async (loc) => Number((await loc.locator('.kpi-valor').textContent()).replace(/[^\d.]/g, ''));
/** El total del cuadro Producto (fila Total), o 0 si está vacío. */
const totalCuadro = async () => {
  const pie = pagina.locator('[data-cuadro="calidad-producto"] tfoot td.num').last();
  if (await pie.count() === 0) return 0;
  return Number((await pie.textContent()).replace(/[^\d.]/g, ''));
};

await ir('/almacenes/calidad');
const sinFiltro = await totalCuadro();
console.log(`   sin filtro: ${sinFiltro} TM en el cuadro`);

for (const t of ['Toneladas bloqueadas', 'Observado', 'Inmovilizado', 'Esperando resultados', 'Solo mercado nacional']) {
  await ir('/almacenes/calidad');
  const valor = await cifra(tarjeta(t));
  await Promise.all([pagina.waitForURL(/cond=/), tarjeta(t).click()]);
  await pagina.locator('h1').first().waitFor();
  const total = await totalCuadro();
  const activa = await tarjeta(t).getAttribute('data-activa');
  const aviso = await pagina.locator('[data-aviso="segmento-calidad"]').textContent();
  revisar(Math.abs(total - valor) <= 0.11 && activa === 'si' && aviso.includes(t),
    `«${t}»: tarjeta ${valor} TM → cuadro ${total} TM, tarjeta marcada, aviso «Viendo solo…»`);
  //  «Detalle» conserva el filtro
  await pagina.click('nav[aria-label="Cómo ver los dictámenes"] >> text=Detalle');
  await pagina.waitForURL(/vista=detalle/);
  revisar(pagina.url().includes('cond='), `«${t}»: al pasar a Detalle sigue filtrado`);
  //  Volver a pulsar la tarjeta quita el filtro
  await Promise.all([pagina.waitForURL((u) => !u.search.includes('cond=')), tarjeta(t).click()]);
  revisar(!(await pagina.locator('[data-aviso="segmento-calidad"]').count()), `«${t}»: pulsarla otra vez quita el filtro`);
}

await ir('/almacenes/calidad?cond=bloqueado');
await pagina.click('[data-accion="quitar-segmento"]');
await pagina.waitForURL((u) => !u.search.includes('cond='));
revisar(Math.abs(await totalCuadro() - sinFiltro) < 0.01, '«Ver todo» vuelve al cuadro completo');

revisar(errores.length === 0, `sin errores en el navegador${errores.length ? ': ' + errores.join(' | ') : ''}`);
await navegador.close();
process.exit(fallas ? 1 : 0);
