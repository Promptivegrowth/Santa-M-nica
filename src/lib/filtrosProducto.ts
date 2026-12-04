/**
 * ============================================================================
 *  FILTROS DEL BUSCADOR DE PRODUCTOS (cotización y pedido) · Isaac 03/12
 * ============================================================================
 *  «Coloca filtros segmentables (como lista que les permita escribir) para
 *  que no estén escribiendo casi todo el producto.»
 *
 *  Encima del buscador van cinco casillas —especie, formato, corte,
 *  presentación y congelamiento— que se escriben o se eligen de su lista. Las
 *  listas se encadenan: con POTA elegida, «Corte» ofrece solo los cortes de
 *  pota. Con algún filtro puesto la lista de productos sale sin escribir nada.
 *
 *  El texto libre del buscador también mejora: busca PALABRA POR PALABRA
 *  («pota anillas 10 kg» encuentra el producto aunque esas palabras estén en
 *  campos distintos), sin importar mayúsculas ni tildes.
 *
 *  Funciones puras, sin React: se prueban en scripts/probar-filtros-producto.mjs.
 * ============================================================================
 */

export const CAMPOS_FILTRO = ['especie', 'formato', 'corte', 'presentacion', 'congelamiento'] as const;
export type CampoFiltro = (typeof CAMPOS_FILTRO)[number];
export type FiltrosProducto = Record<CampoFiltro, string>;

export const FILTROS_VACIOS: FiltrosProducto = {
  especie: '', formato: '', corte: '', presentacion: '', congelamiento: '',
};

export const TITULO_FILTRO: Record<CampoFiltro, string> = {
  especie: 'Especie', formato: 'Formato', corte: 'Corte', presentacion: 'Presentación', congelamiento: 'Congelamiento',
};

/** Lo mínimo que el filtro necesita de cada producto. */
export type ProductoFiltrable = Record<CampoFiltro, string> & { sku: string; disponible_kg: number };

/** Minúsculas, sin tildes y sin espacios de sobra: «Anillas » = «ANILLAS». */
export function normalizar(t: string): string {
  return t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function hayFiltros(f: FiltrosProducto, soloStock = false): boolean {
  return soloStock || CAMPOS_FILTRO.some((k) => normalizar(f[k]) !== '');
}

/**
 * Las casillas cuyo texto es EXACTAMENTE un valor del catálogo. Elegir
 * «BONITO» de la lista de formatos tiene que dar BONITO, no también «BONITO
 * ENTERO» y «BONITO LOMO»; escribir «bonit» a medias, en cambio, filtra por
 * «contiene».
 */
export function casillasExactas(unidades: ProductoFiltrable[], f: FiltrosProducto): Set<CampoFiltro> {
  const exactas = new Set<CampoFiltro>();
  for (const k of CAMPOS_FILTRO) {
    const q = normalizar(f[k]);
    if (q && unidades.some((u) => normalizar(u[k] ?? '') === q)) exactas.add(k);
  }
  return exactas;
}

/**
 * ¿Pasa los filtros? Cada casilla compara por «contiene» (escribir «anill»
 * ya filtra) salvo las exactas. `salvo` deja fuera una casilla: es como se
 * arma la lista de esa misma casilla.
 */
export function cumpleFiltros(
  u: ProductoFiltrable, f: FiltrosProducto, soloStock = false, salvo?: CampoFiltro,
  exactas: Set<CampoFiltro> = new Set(),
): boolean {
  if (soloStock && !(u.disponible_kg > 0)) return false;
  return CAMPOS_FILTRO.every((k) => {
    if (k === salvo) return true;
    const q = normalizar(f[k]);
    if (!q) return true;
    const v = normalizar(u[k] ?? '');
    return exactas.has(k) ? v === q : v.includes(q);
  });
}

/** Las opciones de una casilla, según lo elegido en las DEMÁS. */
export function opcionesDeFiltro<T extends ProductoFiltrable>(
  unidades: T[], f: FiltrosProducto, campo: CampoFiltro, soloStock = false,
): string[] {
  const exactas = casillasExactas(unidades, f);
  const vistos = new Set<string>();
  for (const u of unidades) {
    const v = (u[campo] ?? '').trim();
    if (v && cumpleFiltros(u, f, soloStock, campo, exactas)) vistos.add(v);
  }
  return [...vistos].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
}

/** El texto donde busca el buscador libre: todo lo que identifica al producto. */
function textoDe(u: ProductoFiltrable): string {
  return normalizar(`${u.sku} ${u.especie} ${u.formato} ${u.corte} ${u.presentacion} ${u.congelamiento}`);
}

/** Las palabras del buscador libre (una letra suelta no busca nada). */
export function palabrasDe(busqueda: string): string[] {
  return normalizar(busqueda).split(' ').filter((p) => p.length > 0);
}

/**
 * Los productos que se muestran. Sin filtros hace falta escribir al menos dos
 * letras (como antes); con filtros, la lista sale ya y el texto la afina.
 */
export function buscarProductos<T extends ProductoFiltrable>(
  unidades: T[], busqueda: string, f: FiltrosProducto, soloStock = false, tope = 12,
): T[] {
  const conFiltros = hayFiltros(f, soloStock);
  if (!conFiltros && normalizar(busqueda).length < 2) return [];
  const palabras = palabrasDe(busqueda);
  const exactas = casillasExactas(unidades, f);
  const fuera: T[] = [];
  for (const u of unidades) {
    if (!cumpleFiltros(u, f, soloStock, undefined, exactas)) continue;
    if (palabras.length) {
      const t = textoDe(u);
      if (!palabras.every((p) => t.includes(p))) continue;
    }
    fuera.push(u);
    if (fuera.length >= tope) break;
  }
  return fuera;
}

/** Cuántos productos pasan, sin tope: para decir «30 de 84». */
export function contarProductos<T extends ProductoFiltrable>(
  unidades: T[], busqueda: string, f: FiltrosProducto, soloStock = false,
): number {
  return buscarProductos(unidades, busqueda, f, soloStock, Number.POSITIVE_INFINITY).length;
}
