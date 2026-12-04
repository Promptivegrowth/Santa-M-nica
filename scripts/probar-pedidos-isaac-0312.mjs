#!/usr/bin/env node
/**
 *  Los cuatro pedidos de Isaac del 03/12, en el navegador, con la cuenta COMERCIAL
 *  (el rol de Isaac):
 *    1/3 · Destinos: pantalla con «Nuevo destino», inactivar, activar y eliminar; el
 *          inactivo no sale en la cotización; el embarque ofrece «＋ Otro destino…».
 *    2   · Cotización: filtros segmentables encima del buscador de productos.
 *    4   · Reservas: el producto con toda su descripción.
 *  Crea un destino de prueba y lo elimina al final (no queda nada).
 *     BASE_URL=http://localhost:3108 node scripts/probar-pedidos-isaac-0312.mjs
 */
import { chromium } from 'playwright';
import { ejecutarSQL } from './db.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const PUERTO = 'Puerto Prueba Claude';
const PAIS = 'Testlandia';

let fallas = 0;
const revisar = (ok, texto) => { console.log(`${ok ? '✓' : '✗'} ${texto}`); if (!ok) fallas++; };

const navegador = await chromium.launch({ channel: 'chrome' });
const pagina = await navegador.newPage({ viewport: { width: 1440, height: 900 } });
const errores = [];
pagina.on('pageerror', (e) => errores.push(e.message));

async function entrar(email) {
  await pagina.context().clearCookies();
  await pagina.goto(`${BASE}/login`);
  await pagina.fill('input[type="email"]', email);
  await pagina.fill('input[type="password"]', process.env.CLAVE_DEMO ?? '');
  await Promise.all([pagina.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 }), pagina.click('button[type="submit"]')]);
}
const ir = async (ruta) => { await pagina.goto(`${BASE}${ruta}`, { waitUntil: 'load' }); await pagina.locator('h1').first().waitFor(); };
const fila = () => pagina.locator(`[data-bloque="destinos"] tr`, { hasText: PUERTO });
const aviso = async () => (await pagina.locator('[data-aviso="destinos"]').textContent({ timeout: 15000 }))?.trim();

try {
  await ejecutarSQL(`delete from destinos where puerto = '${PUERTO}'`);
  await entrar('comercial@santamonica.pe');

  /* ---------- 1/3 · Destinos ---------- */
  await ir('/ventas/destinos');
  revisar((await pagina.locator('h1').textContent())?.includes('Destinos'), 'Comercial abre Ventas › Destinos');
  revisar(await pagina.locator('nav a[href="/ventas/destinos"]').count() > 0, 'la entrada «Destinos» sale en el menú de Comercial');

  await pagina.click('[data-accion="nuevo-destino"]');
  await pagina.fill('[data-bloque="formulario-destino"] input[name="puerto"]', PUERTO);
  await pagina.fill('[data-bloque="formulario-destino"] input[name="pais"]', PAIS);
  await pagina.click('[data-accion="guardar-destino"]');
  revisar((await aviso())?.includes('agregado'), 'Nuevo destino: se agrega');
  await fila().first().waitFor({ timeout: 15000 });
  revisar((await fila().getAttribute('data-activo')) === 'si', 'el nuevo aparece en la tabla como Activo');

  await fila().locator('[data-accion="inactivar-destino"]').click();
  revisar((await aviso())?.includes('inactivado'), 'Inactivar: avisa');
  await pagina.waitForFunction((p) => [...document.querySelectorAll('[data-bloque="destinos"] tr')]
    .some((t) => t.textContent.includes(p) && t.getAttribute('data-activo') === 'no'), PUERTO, { timeout: 15000 });
  revisar(true, 'queda Inactivo en la tabla');

  await ir('/ventas/cotizaciones/nueva');
  const opcionesCot = await pagina.locator('select[name="destino"] option').allTextContents();
  revisar(!opcionesCot.some((o) => o.includes(PUERTO)), `cotización: el inactivo NO sale en Destino (${opcionesCot.length} opciones)`);
  revisar(opcionesCot.some((o) => o.includes('Otro destino')), 'cotización: sigue «＋ Otro destino…»');

  await ir('/ventas/destinos');
  await fila().locator('[data-accion="activar-destino"]').click();
  revisar((await aviso())?.includes('vuelve a aparecer'), 'Activar: vuelve a las opciones');
  await ir('/ventas/cotizaciones/nueva');
  revisar((await pagina.locator('select[name="destino"] option').allTextContents()).some((o) => o.includes(PUERTO)), 'cotización: activado, sí sale');

  //  Uno que ya usan documentos no se elimina
  await ir('/ventas/destinos');
  const usado = pagina.locator('[data-bloque="destinos"] tr[data-destino]').filter({ has: pagina.locator('[data-accion="eliminar-destino"][disabled]') });
  revisar(await usado.count() > 0, `los usados en documentos tienen «Eliminar» apagado (${await usado.count()})`);

  await fila().locator('[data-accion="eliminar-destino"]').click();
  await pagina.click('[data-accion="confirmar-eliminar-destino"]');
  revisar((await aviso())?.includes('eliminado'), 'Eliminar: se elimina');
  await pagina.waitForFunction((p) => ![...document.querySelectorAll('[data-bloque="destinos"] tr')].some((t) => t.textContent.includes(p)), PUERTO, { timeout: 15000 });
  const [quedan] = await ejecutarSQL(`select count(*)::int n from destinos where puerto = '${PUERTO}'`);
  revisar(quedan.n === 0, 'ya no está en la base');

  /* ---------- 2 · Filtros del buscador de productos ---------- */
  await ir('/ventas/cotizaciones/nueva');
  const cliente = pagina.locator('select', { has: pagina.locator('option', { hasText: 'Elija un cliente' }) }).first();
  const valorCliente = await cliente.locator('option').nth(1).getAttribute('value');
  await cliente.selectOption(valorCliente);
  const filtros = pagina.locator('[data-bloque="filtros-producto"]');
  revisar(await filtros.locator('input[type="text"][name^="filtro_"], input:not([type])[name^="filtro_"]').count() === 5, 'cotización: 5 filtros (especie, formato, corte, presentación, congelamiento)');
  await filtros.locator('input[name="filtro_especie"]').fill('POTA');
  await pagina.locator('.form-resultados li[role="option"]').first().waitFor({ timeout: 10000 });
  const res = await pagina.locator('.form-resultados li[role="option"]').allTextContents();
  revisar(res.length > 0 && res.every((t) => t.includes('POTA')), `especie POTA sin escribir en el buscador: ${res.length} productos`);
  revisar(await pagina.locator('[data-aviso="mas-resultados"]').count() === 1, 'avisa «Se ven 25 de N»');
  const cortes = await pagina.locator(`datalist[id$="-corte"] option`).count();
  revisar(cortes > 0 && cortes < 184, `la lista de Corte se encadena: ${cortes} cortes de pota`);
  await filtros.locator('input[name="filtro_corte"]').fill('anillas');
  await pagina.locator('input.form-buscador-input').fill('7 kg');
  await pagina.waitForTimeout(300);
  const res2 = await pagina.locator('.form-resultados li[role="option"]').allTextContents();
  revisar(res2.length > 0 && res2.every((t) => /anillas/i.test(t) && / 7(\.\d+)? KG/i.test(t)), `+ corte «anillas» + texto «7 kg»: ${res2.length}`);
  await pagina.locator('.form-resultados li[role="option"] button').first().click();
  await pagina.waitForTimeout(400);
  revisar(await pagina.locator('table.datos tbody tr').count() >= 1, 'clic en un resultado lo agrega a la cotización');
  revisar(await filtros.locator('input[name="filtro_especie"]').inputValue() === 'POTA', 'los filtros quedan puestos para agregar el siguiente');
  await pagina.click('[data-accion="limpiar-filtros"]');
  revisar(await filtros.locator('input[name="filtro_especie"]').inputValue() === '', '«Limpiar filtros» los quita');

  /* ---------- 4 · Reservas con el producto completo ---------- */
  await ir('/almacenes/reservas');
  const celdas = await pagina.locator('td[data-col="producto"]').allTextContents();
  revisar(celdas.length > 0 && celdas.every((t) => t.includes('SKU')), `reservas: ${celdas.length} filas con el SKU`);
  revisar(celdas.some((t) => /\d+ X \d+ KG/i.test(t)), 'reservas: con la presentación (p. ej. «2 X 10 KG»)');
  const equiv = celdas.find((t) => t.includes('Equivalente'));
  if (equiv) revisar(/se pidió .*KG/i.test(equiv), `equivalente explica el saco: «${equiv.replace(/\s+/g, ' ').slice(0, 140)}»`);
  console.log('   ej.:', celdas[0]?.replace(/\s+/g, ' ').slice(0, 160));

  /* ---------- Configuración › Maestros › Destinos lleva a la pantalla ---------- */
  await entrar('gerencia@santamonica.pe');
  await ir('/configuracion?t=maestros');
  revisar(await pagina.locator('a.tarjeta-maestro[href="/ventas/destinos"]').count() === 1, 'Configuración › Destinos abre la nueva pantalla');

  //  Embarque (lo arman Gerencia, Operaciones, Comex y Almacén): el mismo campo con «＋ Otro destino…»
  await ir('/logistica/embarques/nuevo');
  const opcionesEmb = await pagina.locator('select[name="destino"] option').allTextContents();
  revisar(opcionesEmb[0]?.includes('Sin especificar') && opcionesEmb.some((o) => o.includes('Otro destino')), `embarque nuevo: Destino con «＋ Otro destino…» (${opcionesEmb.length} opciones)`);
  const [emb] = await ejecutarSQL("select id, destino_id from embarques where destino_id is not null and estado = 'planificado' order by id desc limit 1");
  if (emb) {
    await ir(`/logistica/embarques/${emb.id}`);
    await pagina.click('[data-accion="editar-embarque"]');
    const sel = pagina.locator('select[name="destino"]');
    revisar(await sel.count() === 1 && (await sel.inputValue()) === String(emb.destino_id) && (await sel.locator('option').allTextContents()).some((o) => o.includes('Otro destino')),
      `embarque ${emb.id} (editar): conserva su destino y ofrece «＋ Otro destino…»`);
  }

  revisar(errores.length === 0, `sin errores en el navegador${errores.length ? ': ' + errores.join(' | ') : ''}`);
} finally {
  await ejecutarSQL(`delete from destinos where puerto = '${PUERTO}'`).catch(() => {});
  await navegador.close();
}
process.exit(fallas ? 1 : 0);
