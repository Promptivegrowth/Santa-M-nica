#!/usr/bin/env node
/**
 * ============================================================================
 *  PRUEBA · «Mejora en ERP Ventas» (Oliver, 03/12)
 * ============================================================================
 *  Recorre con Chrome, como Gerencia, cada punto del documento y solo LEE:
 *  no guarda nada. Uso:
 *     BASE_URL=http://localhost:3108 node scripts/probar-mejoras-0312.mjs
 *     CAPTURAS=<carpeta> para guardar capturas.
 * ============================================================================
 */
import { chromium } from 'playwright';
import path from 'node:path';
import './db.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const CAPTURAS = process.env.CAPTURAS ?? '';
let ok = 0;
const fallos = [];
const comprobar = (nombre, cond, detalle = '') => {
  if (cond) { ok++; console.log(`   OK  ${nombre}`); }
  else { fallos.push(nombre); console.log(`   ..  ${nombre}${detalle ? `  (${detalle})` : ''}`); }
};
const titulo = (t) => console.log(`\n-- ${t}`);

const navegador = await chromium.launch({ channel: 'chrome' });
const pagina = await navegador.newPage({ viewport: { width: 1500, height: 950 } });
const erroresConsola = [];
pagina.on('console', (m) => { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) erroresConsola.push(`${pagina.url()} · ${m.text()}`); });
pagina.on('pageerror', (e) => erroresConsola.push(`${pagina.url()} · ${e.message}`));
const foto = async (n) => { if (CAPTURAS) await pagina.screenshot({ path: path.join(CAPTURAS, `${n}.png`), fullPage: true }); };
const ir = async (ruta) => { await pagina.goto(`${BASE}${ruta}`, { waitUntil: 'load' }); await pagina.locator('h1').first().waitFor(); };
const textos = (sel) => pagina.locator(sel).allInnerTexts();

await ir('/login');
await pagina.fill('input[type="email"]', 'gerencia@santamonica.pe');
await pagina.fill('input[type="password"]', process.env.CLAVE_DEMO ?? '');
await Promise.all([pagina.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 }), pagina.click('button[type="submit"]')]);

/* ---------------------------------------------------------------- */
titulo('Existencias');
await ir('/almacenes/existencias');
const pestanas = (await textos('.pestanas-linea .pestana')).map((t) => t.trim());
comprobar('Botones en orden especie / familia / corte', JSON.stringify(pestanas) === JSON.stringify(['Por especie', 'Por familia comercial', 'Por corte']), JSON.stringify(pestanas));
const cab = (await textos('[data-cuadro="reparto"] thead th')).map((t) => t.trim().toUpperCase());
comprobar('Columnas VALOR USD/TN y VALOR TOTAL USD', cab.includes('VALOR USD/TN') && cab.includes('VALOR TOTAL USD'), cab.join('|'));
comprobar('Sin cobertura ni lista de lotes en la portada', (await pagina.locator('#cobertura').count()) === 0 && (await pagina.getByText('posiciones con saldo').count()) === 0);
comprobar('Sigue «Ver por almacén»', (await pagina.locator('[data-accion="por-almacen"]').count()) === 1);
const especies = await pagina.locator('[data-cuadro="reparto"] tbody tr').count();
comprobar('Por especie lista especies', especies >= 3, String(especies));
const usdTn = await pagina.locator('[data-cuadro="reparto"] tbody tr').first().locator('[data-celda="usd-tn"]').innerText();
comprobar('USD/TN con cifra', /US\$/.test(usdTn), usdTn);
await foto('01-existencias-especie');
await pagina.locator('[data-cuadro="reparto"] tbody tr').first().locator('td').first().locator('a').click();
await pagina.waitForURL(/eje=familia/).catch(() => {}); await pagina.locator('h1').first().waitFor(); await pagina.waitForTimeout(400);
comprobar('Pulsar la especie abre sus familias', /eje=familia/.test(pagina.url()) && /especie=/.test(pagina.url()), pagina.url());
const familiaUno = (await pagina.locator('[data-cuadro="reparto"] tbody tr').first().locator('td').first().innerText()).trim();
await foto('02-existencias-familia');
await pagina.locator('[data-cuadro="reparto"] tbody tr').first().locator('td').first().locator('a').click();
await pagina.waitForURL(/eje=corte/).catch(() => {}); await pagina.locator('h1').first().waitFor(); await pagina.waitForTimeout(400);
comprobar(`Pulsar la familia (${familiaUno}) abre sus cortes`, /eje=corte/.test(pagina.url()) && /familia=/.test(pagina.url()), pagina.url());
const cortes = await pagina.locator('[data-cuadro="reparto"] tbody tr').count();
comprobar('Hay cortes', cortes >= 1, String(cortes));
await foto('03-existencias-corte');
await pagina.locator('[data-cuadro="reparto"] tbody tr').first().getByText('Ver pallets').click();
await pagina.waitForURL(/existencias\/lotes/).catch(() => {}); await pagina.locator('h1').first().waitFor(); await pagina.waitForTimeout(400);
comprobar('El corte abre sus pallets', pagina.url().includes('/almacenes/existencias/lotes') && (await pagina.getByText('posiciones con saldo').count()) > 0, pagina.url());
await ir('/almacenes/existencias/lotes');
comprobar('«Ver por lote» conserva cobertura y lotes', (await pagina.locator('#cobertura').count()) === 1 && (await pagina.locator('table.datos').count()) >= 2);
await ir('/almacenes/existencias/por-almacen');
comprobar('Por almacén carga', (await pagina.locator('h1').innerText()).length > 0);

/* ---------------------------------------------------------------- */
titulo('Pedidos');
await ir('/ventas/pedidos');
const vistas = (await textos('nav.pestanas .pestana')).map((t) => t.trim());
comprobar('Sin «Por aprobar»', !vistas.includes('Por aprobar'), vistas.join('|'));
comprobar('Sin tarjeta «Valor de la venta»', (await pagina.locator('.kpi', { hasText: /valor de la venta/i }).count()) === 0);
comprobar('Lista plegada al entrar', (await pagina.locator('tr[data-detalle]').count()) === 0);
const flechas = pagina.locator('button.boton-desplegar');
comprobar('Cada pedido con flecha', (await flechas.count()) > 0, String(await flechas.count()));
await flechas.first().click();
comprobar('La flecha despliega el detalle', (await pagina.locator('tr[data-detalle]').count()) === 1 && (await pagina.locator('tr[data-detalle] .detalle-proforma').count()) === 1);
await foto('04-pedidos-desplegado');
await flechas.first().click();
comprobar('Y lo vuelve a plegar', (await pagina.locator('tr[data-detalle]').count()) === 0);
await pagina.locator('[data-atajo="productos"]').click();
await pagina.waitForURL(/productos=si/).catch(() => {}); await pagina.locator('h1').first().waitFor(); await pagina.waitForTimeout(400);
comprobar('«Desplegar todos» abre todos', (await pagina.locator('tr[data-detalle]').count()) === (await flechas.count()));

/* ---------------------------------------------------------------- */
titulo('Control de pedidos');
await ir('/ventas/control');
comprobar('Sin «Pedidos completos»', (await pagina.locator('.kpi', { hasText: /pedidos completos/i }).count()) === 0);
comprobar('Quedan 5 tarjetas', (await pagina.locator('.kpi').count()) === 5, String(await pagina.locator('.kpi').count()));

/* ---------------------------------------------------------------- */
titulo('Calidad');
await ir('/almacenes/calidad');
const pc = (await textos('.pestanas-linea .pestana')).map((t) => t.trim());
comprobar('Botones Producto y Detalle', JSON.stringify(pc) === JSON.stringify(['Producto', 'Detalle']), JSON.stringify(pc));
const cabC = (await textos('[data-cuadro="calidad-producto"] thead th')).map((t) => t.trim().toUpperCase());
comprobar('Producto: especie, familia, corte, tonelaje', ['ESPECIE', 'FAMILIA', 'CORTE', 'TONELAJE'].every((c) => cabC.includes(c)), cabC.join('|'));
const prods = await pagina.locator('[data-cuadro="calidad-producto"] tbody tr').count();
comprobar('Hay productos observados', prods > 0, String(prods));
await pagina.locator('[data-cuadro="calidad-producto"] button.boton-desplegar').first().click();
comprobar('Pulsar un producto muestra su observación', (await pagina.locator('[data-cuadro="calidad-producto"] .detalle-proforma tbody tr').count()) > 0);
await foto('05-calidad-producto');
await pagina.getByRole('link', { name: 'Detalle', exact: true }).click();
await pagina.waitForURL(/vista=detalle/).catch(() => {}); await pagina.locator('h1').first().waitFor(); await pagina.waitForTimeout(400);
comprobar('Detalle muestra el cuadro de lotes', /vista=detalle/.test(pagina.url()) && (await pagina.locator('[data-celda="motivo"]').count()) > 0);

/* ---------------------------------------------------------------- */
titulo('Despachos');
await ir('/logistica/despachos');
const cabD = (await textos('[data-cuadro="despachos"] > thead th')).map((t) => t.trim().toUpperCase());
const iP = cabD.indexOf('FECHA PROGRAMADA'); const iS = cabD.indexOf('SALIDA');
comprobar('Fecha programada antes de Salida', iP > -1 && iP === iS - 1, cabD.join('|'));
const prog = await pagina.locator('[data-celda="programada"]').first().innerText();
comprobar('Con fecha', /\d{2}\/\d{2}\/\d{4}/.test(prog), prog);
await foto('06-despachos');

/* ---------------------------------------------------------------- */
titulo('Planificador y Tiempos');
await ir('/logistica/planificador');
comprobar('Planificador sin tope ni domingo', (await pagina.locator('.kpi', { hasText: /tope simult|salidas en domingo/i }).count()) === 0);
await ir('/ventas/tiempos');
comprobar('Tiempos sin «El pedido normal»', (await pagina.locator('.kpi', { hasText: /pedido normal/i }).count()) === 0);

/* ---------------------------------------------------------------- */
titulo('Alerta de prioridad de salida');
await ir('/alertas');
comprobar('Tarjeta en Alertas principales', (await pagina.locator('[data-bloque="principales"] .kpi', { hasText: /prioridad de salida/i }).count()) === 1);
comprobar('Aviso en la lista', (await pagina.getByText('Productos con prioridad de salida').count()) >= 1);
await ir('/almacenes/alertas#prioridad-salida');
const pri = await pagina.locator('[data-cuadro="prioridad-salida"] tbody tr').count();
comprobar('Cuadro de prioridad con productos', pri > 0, String(pri));
await foto('07-prioridad-salida');

console.log(`\n${ok} OK · ${fallos.length} fallos`);
if (erroresConsola.length) { console.log('\nErrores de consola:'); for (const e of erroresConsola) console.log('  ', e); }
await navegador.close();
process.exit(fallos.length || erroresConsola.length ? 1 : 0);
