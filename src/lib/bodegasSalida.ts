/**
 * ============================================================================
 *  EL ALMACÉN DE SALIDA DE UN EMBARQUE (Dany, 28/11)
 * ============================================================================
 *  «En almacén de salida, que tome como general Santa Mónica, no por cámara.»
 *
 *  Un contenedor de la planta se llena con pallets de Cámara 01, 02 y 03: para
 *  el embarque la bodega es SANTA MÓNICA. Las cámaras de un mismo operador
 *  (almacenes.operador) son un solo lugar de salida; Freeko, Depsa y las demás
 *  siguen siendo uno cada una.
 *
 *  En la base el embarque sigue apuntando a una bodega concreta (la que
 *  representa al grupo: la de número más bajo, o la que ya tenía). Lo que
 *  cambia es que todo lo que compara «¿está en la bodega del embarque?»
 *  compara contra el GRUPO, y que al despachar los pallets de otra cámara del
 *  grupo pasan primero a la del embarque (ver despachos/acciones.ts).
 * ============================================================================
 */

export type Bodega = { id: number; nombre: string; operador?: string | null };

/** «Santa Mónica · Cámara 02» → «Santa Mónica»; «Freeko» → «Freeko». */
export const lugarDe = (b: Pick<Bodega, 'nombre' | 'operador'>) =>
  String(b.operador || String(b.nombre ?? '').split('·')[0]).trim();

export type Salidas = {
  /** La bodega que representa al grupo de esta (la de número más bajo). */
  representante: (id: number) => number;
  /** Todas las bodegas del grupo de esta, ella incluida. */
  grupo: (id: number) => number[];
  /** ¿Son el mismo lugar de salida? */
  mismoLugar: (a: number, b: number) => boolean;
  /** «Santa Mónica», «Freeko»… */
  nombre: (id: number) => string;
  /** Una opción por lugar, con el id de su representante, en el orden recibido. */
  opciones: { id: number; nombre: string }[];
};

export function armarSalidas(bodegas: Bodega[]): Salidas {
  const lugar = new Map<number, string>();
  const ids = new Map<string, number[]>();
  for (const b of bodegas) {
    const l = lugarDe(b);
    lugar.set(Number(b.id), l);
    ids.set(l, [...(ids.get(l) ?? []), Number(b.id)]);
  }
  const grupo = (id: number) => ids.get(lugar.get(Number(id)) ?? '') ?? [Number(id)];
  const representante = (id: number) => Math.min(...grupo(id));
  const opciones: { id: number; nombre: string }[] = [];
  for (const b of bodegas) {
    const r = representante(Number(b.id));
    if (!opciones.some((o) => o.id === r)) opciones.push({ id: r, nombre: lugarDe(b) });
  }
  return {
    representante,
    grupo,
    mismoLugar: (a, b) => grupo(a).includes(Number(b)),
    nombre: (id) => lugar.get(Number(id)) ?? '—',
    opciones,
  };
}
