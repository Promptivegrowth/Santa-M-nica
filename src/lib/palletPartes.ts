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
