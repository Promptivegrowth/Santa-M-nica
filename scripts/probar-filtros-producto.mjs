#!/usr/bin/env node
/**
 *  Filtros del buscador de productos (Isaac 03/12), con el catálogo REAL. Solo lectura.
 *     node scripts/probar-filtros-producto.mjs
 */
import path from 'node:path';
import { createJiti } from 'jiti';
import { ejecutarSQL } from './db.mjs';
const consultar = async (sql) => { const r = await ejecutarSQL(sql); return Array.isArray(r) ? r : []; };

const jiti = createJiti(import.meta.url, { alias: { '@/': path.resolve('src') + '/' } });
const F = await jiti.import('@/lib/filtrosProducto');

let fallas = 0;
const revisar = (ok, texto) => { console.log(`${ok ? '✓' : '✗'} ${texto}`); if (!ok) fallas++; };

const filas = await consultar(`
  select sp.id, s.codigo sku, e.nombre especie, f.nombre formato, s.corte,
         concat_ws(' · ', p.descripcion, p.codigo) presentacion, coalesce(p.congelamiento::text, '') congelamiento
    from sku_presentaciones sp join skus s on s.id = sp.sku_id
    join especies e on e.id = s.especie_id join formatos f on f.id = s.formato_id
    join presentaciones p on p.id = sp.presentacion_id
   where sp.activo order by sp.id`);
const stock = new Map((await consultar(`select sku_presentacion_id id, sum(disponible_kg) kg from v_disponibilidad group by 1`))
  .map((r) => [Number(r.id), Number(r.kg)]));
const U = filas.map((r) => ({ ...r, corte: r.corte ?? '', disponible_kg: stock.get(Number(r.id)) ?? 0 }));
console.log(`catálogo: ${U.length} unidades`);

const V = F.FILTROS_VACIOS;
revisar(F.buscarProductos(U, '', V).length === 0, 'sin filtros ni texto: no lista nada (como antes)');
revisar(F.buscarProductos(U, 'p', V).length === 0, 'una letra sin filtros: nada');

const pota = { ...V, especie: 'pota' };
const rp = F.buscarProductos(U, '', pota, false, 1e9);
revisar(rp.length > 0 && rp.every((u) => u.especie === 'POTA'), `especie «pota» (minúsculas): ${rp.length} productos, todos POTA`);

const cortesPota = F.opcionesDeFiltro(U, pota, 'corte');
const cortesTodos = F.opcionesDeFiltro(U, V, 'corte');
revisar(cortesPota.length > 0 && cortesPota.length < cortesTodos.length, `cortes encadenados: ${cortesPota.length} de pota vs ${cortesTodos.length} en total`);
revisar(F.opcionesDeFiltro(U, pota, 'especie').length === new Set(U.map((u) => u.especie)).size,
  'la casilla Especie sigue ofreciendo todas las especies aunque esté puesta');

const corte = cortesPota.find((c) => /anilla/i.test(c)) ?? cortesPota[0];
const dos = { ...pota, corte };
const rd = F.buscarProductos(U, '', dos, false, 1e9);
revisar(rd.length > 0 && rd.every((u) => u.especie === 'POTA' && u.corte === corte), `pota + corte «${corte}»: ${rd.length}`);

const parcial = F.buscarProductos(U, '', { ...V, corte: corte.slice(0, 4).toLowerCase() }, false, 1e9);
revisar(parcial.some((u) => u.corte === corte), `corte escrito a medias («${corte.slice(0, 4).toLowerCase()}») ya filtra`);

//  Varias palabras en campos distintos
const ej = rd[0];
const q = `${ej.especie.toLowerCase()} ${ej.corte.split(' ')[0].toLowerCase()} ${ej.sku}`;
const rq = F.buscarProductos(U, q, V, false, 1e9);
revisar(rq.some((u) => u.id === ej.id), `texto palabra por palabra «${q}» encuentra el producto`);

revisar(F.buscarProductos(U, 'atún', V, false, 1e9).length === F.buscarProductos(U, 'ATUN', V, false, 1e9).length &&
  F.buscarProductos(U, 'atun', V, false, 1e9).length > 0, 'sin importar tildes ni mayúsculas (atún = ATUN)');

const conStock = F.buscarProductos(U, '', V, true, 1e9);
revisar(conStock.length > 0 && conStock.every((u) => u.disponible_kg > 0), `solo con stock: ${conStock.length} productos, todos con stock`);

revisar(F.buscarProductos(U, '', pota, false, 25).length <= 25 && F.contarProductos(U, '', pota) === rp.length, 'tope de 25 y conteo total');
revisar(F.buscarProductos(U, '', { ...V, especie: 'zzzz' }).length === 0, 'filtro sin coincidencias: lista vacía');

//  Elegido de la lista = exacto; escrito a medias = contiene
const exacto = F.buscarProductos(U, '', { ...V, formato: 'BONITO' }, false, 1e9);
const medias = F.buscarProductos(U, '', { ...V, formato: 'bonit' }, false, 1e9);
revisar(exacto.every((u) => u.formato === 'BONITO') && medias.some((u) => u.formato !== 'BONITO'),
  `formato «BONITO» elegido: solo BONITO (${exacto.length}); «bonit» a medias: también BONITO ENTERO/LOMO (${medias.length})`);

process.exit(fallas ? 1 : 0);
