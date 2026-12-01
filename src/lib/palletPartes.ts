/**
 * ============================================================================
 *  UN PALLET ARMADO EN VARIAS FECHAS (Dany, 28/11)
 * ============================================================================
 *  «Este pallet lo tengo con 100 sacos pero solo me figuran 97 de una fecha;
 *  los 3 que tengo son de otra fecha. Son todos los pallets que están
 *  conformados por diferentes fechas.»
 *
 *  En su Excel cada parte de un pallet es una fila con el código del día en
 *  que se produjo: NU J06 26 30949 (97 sacos, 6/11) y NU J07 26 30949 (3
 *  sacos, 7/11) son el MISMO pallet físico, el 30949. El ERP las guarda como
 *  dos lotes —así cuadra con el Excel y cada parte conserva su fecha—, pero en
 *  la cámara es uno y se carga entero. Lo que lo identifica es el año y el
 *  número; el prefijo (NU/FL) y el día (J06/J07) cambian de una parte a otra.
 * ============================================================================
 */

/**
 * «NU J06 26 30949» → «26 30949». null si el código no tiene esa forma
 * (los «SM 26 02 001» o los números cortos que se repiten, como RT … 001).
 */
export function numeroDePallet(codigo: string): string | null {
  const m = /^[A-Z]+\s+[A-Z]{1,2}\d{1,2}\s+(\d{2})\s+(\d{4,6})$/.exec(String(codigo ?? '').trim().toUpperCase());
  return m ? `${m[1]} ${m[2]}` : null;
}

/** Una parte de un pallet de varias fechas, con su stock en una bodega. */
export type ParteDePallet = {
  lote_id: number;
  pallet: string;
  fecha: string;
  bultos: number;
  fisico_kg: number;
  reservado_kg: number;
};

/** Lo que se registra en cada parte. */
export type Reparto = { lote_id: number; pallet: string; bultos: number; peso_kg: number };

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Reparte un ajuste del pallet entero entre sus partes (Dany, 01/12: «este
 * pallet tiene 50, solo está jalando de una fecha»).
 *  · Si suma, va a la parte más nueva.
 *  · Si resta, sale primero de lo más antiguo (FIFO), pero dejando para el
 *    final las partes con kilos apartados para un pedido. Los kilos acompañan
 *    a los bultos según el peso de cada parte; la última parte que da bultos
 *    se lleva el resto de los kilos.
 * Devuelve null si el pallet no alcanza.
 */
export function repartirEnPartes(partes: ParteDePallet[], signo: 1 | -1, bultos: number, pesoKg: number): Reparto[] | null {
  const orden = [...partes].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.lote_id - b.lote_id);
  if (!orden.length || !(pesoKg > 0)) return null;
  if (signo === 1) {
    const u = orden[orden.length - 1];
    return [{ lote_id: u.lote_id, pallet: u.pallet, bultos, peso_kg: r3(pesoKg) }];
  }
  orden.sort((a, b) => Number(a.reservado_kg > 0.001) - Number(b.reservado_kg > 0.001));
  let restoB = bultos;
  let restoK = r3(pesoKg);
  const salida: Reparto[] = [];
  for (const p of orden) {
    if (restoB <= 0 && restoK <= 0.0005) break;
    if (p.bultos <= 0 && p.fisico_kg <= 0.0005) continue;
    const b = Math.min(restoB, p.bultos);
    const k = restoB - b > 0 || bultos === 0
      ? Math.min(restoK, b > 0 ? r3(b * p.fisico_kg / p.bultos) : p.fisico_kg)
      : Math.min(restoK, p.fisico_kg);
    if (bultos > 0 && b === 0 && restoB > 0) continue;
    if (b === 0 && k <= 0.0005) continue;
    salida.push({ lote_id: p.lote_id, pallet: p.pallet, bultos: b, peso_kg: r3(k) });
    restoB -= b;
    restoK = r3(restoK - k);
  }
  return restoB > 0 || restoK > 0.0005 ? null : salida;
}
