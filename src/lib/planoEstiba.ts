/**
 * ============================================================================
 *  PLANO DE ESTIBA: QUE SIGA A LO CARGADO (Dany, 01/12)
 * ============================================================================
 *  «Cambio de estiba de planos y cubicaje.» Antes el plano se quedaba como
 *  estaba aunque cambiara el contenedor: un pallet agregado no entraba en él,
 *  uno quitado dejaba un hueco y cambiar los sacos por fila no lo rehacía.
 *  Ahora, cada vez que cambia lo cargado o el contenedor, el plano se
 *  reacomoda conservando el ORDEN que ya tenía (lo de la fila 1 sigue al
 *  fondo, aunque se haya movido a mano):
 *    1. lo de pallets que ya no están se va;
 *    2. si un pallet tiene menos sacos, se quitan sus últimos;
 *    3. lo que falta colocar (un pallet nuevo) va a continuación, por FIFO;
 *    4. todo se vuelve a llenar fila por fila con el cupo del contenedor.
 *  Lo que no cabe en las filas del contenedor queda sin colocar y se dice.
 * ============================================================================
 */

export type Celda = { lote_id: number; fila: number; sacos: number };
export type LoteParaPlano = { lote_id: number; bultos: number; fecha: string };

export function reacomodarPlano(
  celdas: Celda[],
  lotes: LoteParaPlano[],
  filas: number,
  cupo: number,
): { celdas: Celda[]; sinLugar: number } {
  const orden = [...lotes].sort((a, b) => (a.fecha ?? '').localeCompare(b.fecha ?? '') || a.lote_id - b.lote_id);
  const posicion = new Map(orden.map((l, i) => [l.lote_id, i]));

  //  La secuencia de carga, del fondo a la puerta.
  const secuencia: { lote_id: number; sacos: number }[] = [];
  for (const c of [...celdas]
    .filter((c) => posicion.has(c.lote_id) && c.sacos > 0)
    .sort((a, b) => a.fila - b.fila || posicion.get(a.lote_id)! - posicion.get(b.lote_id)!)) {
    const u = secuencia[secuencia.length - 1];
    if (u && u.lote_id === c.lote_id) u.sacos += c.sacos;
    else secuencia.push({ lote_id: c.lote_id, sacos: c.sacos });
  }

  for (const l of orden) {
    let puesto = secuencia.filter((x) => x.lote_id === l.lote_id).reduce((t, x) => t + x.sacos, 0);
    //  Sobran: se quitan desde la puerta hacia el fondo.
    for (let i = secuencia.length - 1; i >= 0 && puesto > l.bultos; i--) {
      if (secuencia[i].lote_id !== l.lote_id) continue;
      const q = Math.min(secuencia[i].sacos, puesto - l.bultos);
      secuencia[i].sacos -= q;
      puesto -= q;
    }
    //  Faltan: van a continuación.
    if (puesto < l.bultos) secuencia.push({ lote_id: l.lote_id, sacos: l.bultos - puesto });
  }

  const salida = new Map<string, Celda>();
  let fila = 1;
  let libre = cupo;
  let sinLugar = 0;
  for (const tramo of secuencia) {
    let resto = tramo.sacos;
    while (resto > 0) {
      if (fila > filas || cupo <= 0) { sinLugar += resto; break; }
      const n = Math.min(resto, libre);
      const k = `${tramo.lote_id}:${fila}`;
      const c = salida.get(k);
      if (c) c.sacos += n; else salida.set(k, { lote_id: tramo.lote_id, fila, sacos: n });
      resto -= n;
      libre -= n;
      if (libre === 0) { fila += 1; libre = cupo; }
    }
  }
  return { celdas: [...salida.values()], sinLugar };
}

/** ¿El plano cuadra? Lo mismo que exige «Guardar plano», para el despacho. */
export function problemasDelPlano(
  celdas: Celda[],
  lotes: { lote_id: number; bultos: number; pallet: string }[],
  filas: number,
  cupo: number,
): string[] {
  const lista: string[] = [];
  const porLote = new Map<number, number>();
  const porFila = new Map<number, number>();
  for (const c of celdas) {
    porLote.set(c.lote_id, (porLote.get(c.lote_id) ?? 0) + c.sacos);
    porFila.set(c.fila, (porFila.get(c.fila) ?? 0) + c.sacos);
  }
  for (const l of lotes) {
    const p = porLote.get(l.lote_id) ?? 0;
    if (p < l.bultos) lista.push(`${l.pallet}: faltan ${l.bultos - p} sacos por colocar en el plano.`);
    if (p > l.bultos) lista.push(`${l.pallet}: el plano tiene ${p - l.bultos} sacos de más.`);
  }
  for (const [f, n] of porFila) {
    if (f > filas) lista.push(`La fila ${f} no existe: el contenedor tiene ${filas}.`);
    else if (n > cupo) lista.push(`La fila ${f} lleva ${n} sacos y caben ${cupo}.`);
  }
  return lista;
}

/** Plantillas de contenedor: salen de Configuración (parámetros de logística). */
export type PlantillaContenedor = { clave: string; nombre: string; filas: number; sacos_por_fila: number; tope_kg: number };

export function plantillasDeParametros(p: Map<string, string>): PlantillaContenedor[] {
  const n = (k: string, d: number) => Number(p.get(k) ?? d) || d;
  return [
    { clave: '40', nombre: "Reefer 40'", filas: n('contenedor_filas', 22), sacos_por_fila: n('contenedor_sacos_por_fila', 61), tope_kg: n('contenedor_tope_kg', 27000) },
    { clave: '20', nombre: "Reefer 20'", filas: n('contenedor_20_filas', 11), sacos_por_fila: n('contenedor_20_sacos_por_fila', 61), tope_kg: n('contenedor_20_tope_kg', 27000) },
  ];
}

export const CLAVES_PLANTILLAS = [
  'contenedor_filas', 'contenedor_sacos_por_fila', 'contenedor_tope_kg',
  'contenedor_20_filas', 'contenedor_20_sacos_por_fila', 'contenedor_20_tope_kg',
];
