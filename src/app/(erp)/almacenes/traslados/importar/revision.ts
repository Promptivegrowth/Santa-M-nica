/**
 * ============================================================================
 *  IMPORTAR TRASLADOS · de texto del Excel a una línea de traslado
 * ============================================================================
 *  Cada fila del Excel es un pallet que se mueve. Aquí se busca el pallet por
 *  su código, las bodegas por su nombre, se calculan bultos y kilos si vienen
 *  vacíos (va el pallet entero), y se le aplica la regla del formulario
 *  «Nuevo traslado» (registro.ts, problemaLinea): saldo en el origen, sin
 *  bloqueo de Calidad, que no vaya ya en otro traslado. Lo apartado para un
 *  pedido SÍ se traslada: ya ocurrió, y la reserva viaja con el pallet (097,
 *  Dany 30/11). Además, que el pallet no se repita en el archivo.
 *
 *  079 · Son traslados YA HECHOS: la fecha es obligatoria, de hoy hacia
 *  atrás y no antes de que el pallet se produjera; la guía va con su fila.
 *
 *  Dany 27/12 · Un pallet armado en dos fechas viene en dos filas con el
 *  código de cada día (AL K03 26 34190 = 16 y AL K05 26 34190 = 44), pero
 *  el ERP lo tiene como un solo pallet: al ingresar la parte del día 5 se
 *  completó el del día 3 (pallet_completar). El código que ya no existe se
 *  busca por su número (palletPartes) y las filas que caen en el mismo
 *  pallet se trasladan juntas, como una sola línea con la suma.
 *
 *  No es una acción del servidor: la llaman las acciones de importación.
 * ============================================================================
 */
import { normalizarTexto, leerNumero, leerFecha } from '@/lib/importacionExcel';
import { hoyEnLima } from '@/lib/fechas';
import { numeroDePallet } from '@/lib/palletPartes';
import {
  cargarContextoTraslado, problemaLinea, kgPorBulto,
  type ClienteBase, type ContextoTraslado, type LineaTraslado,
} from '../registro';
import type { ErrorColumna, EstadoFila } from '../../ingresos/importar/columnas';
import { guardarRevision } from '../../ingresos/importar/revision';

export type BodegaT = { id: number; nombre: string; codigo: string; activo: boolean };

export type ContextoImportTraslado = ContextoTraslado & {
  hoy: string;
  bodegas: BodegaT[];
  /** Código de pallet (normalizado) → lotes con ese código. */
  lotes: Map<string, number[]>;
  /** Lote → su fecha de producción (AAAA-MM-DD): un traslado no puede ser anterior. */
  produccion: Map<number, string>;
  /** Código del Excel que no existe tal cual → los códigos del sistema con su mismo número. */
  alias: Map<string, string[]>;
};

export const normalizarCodigo = (c: string) => String(c ?? '').trim().toUpperCase();

export async function cargarContextoImport(supabase: ClienteBase, codigos: string[]): Promise<ContextoImportTraslado> {
  const unicos = [...new Set(codigos.map(normalizarCodigo).filter(Boolean))];
  const lotes = new Map<string, number[]>();
  const produccion = new Map<number, string>();
  for (let i = 0; i < unicos.length; i += 150) {
    const { data } = await supabase.from('lotes').select('id, codigo_pallet, fecha_produccion').in('codigo_pallet', unicos.slice(i, i + 150));
    for (const l of data ?? []) {
      const c = normalizarCodigo(String(l.codigo_pallet));
      lotes.set(c, [...(lotes.get(c) ?? []), Number(l.id)]);
      if (l.fecha_produccion) produccion.set(Number(l.id), String(l.fecha_produccion).slice(0, 10));
    }
  }
  /* El código que no existe tal cual puede ser la parte de otro día de un
     pallet que el sistema ya unió: se busca por su número (Dany 27/12). */
  const alias = new Map<string, string[]>();
  for (const c of unicos.filter((x) => !lotes.has(x)).slice(0, 100)) {
    const num = numeroDePallet(c);
    if (!num) continue;
    const { data } = await supabase.from('lotes').select('id, codigo_pallet, fecha_produccion').like('codigo_pallet', `% ${num}`);
    const mismos = (data ?? []).filter((l) => numeroDePallet(String(l.codigo_pallet)) === num);
    if (!mismos.length) continue;
    lotes.set(c, mismos.map((l) => Number(l.id)));
    alias.set(c, [...new Set(mismos.map((l) => normalizarCodigo(String(l.codigo_pallet))))]);
    for (const l of mismos) if (l.fecha_produccion) produccion.set(Number(l.id), String(l.fecha_produccion).slice(0, 10));
  }
  const [{ data: bodegas }, ctx] = await Promise.all([
    supabase.from('almacenes').select('id, nombre, codigo, activo').order('orden').order('nombre'),
    cargarContextoTraslado(supabase, [...lotes.values()].flat()),
  ]);
  return {
    ...ctx,
    hoy: hoyEnLima(),
    lotes,
    produccion,
    alias,
    bodegas: (bodegas ?? []).map((b) => ({ id: Number(b.id), nombre: String(b.nombre), codigo: String(b.codigo), activo: Boolean(b.activo) })),
  };
}

export type FilaTrasladoInterpretada = {
  origen_id: number;
  destino_id: number;
  fecha: string | null;
  guia: string | null;
  observaciones: string | null;
  linea: LineaTraslado | null;
  errores: ErrorColumna[];
  /** Lo que se interpretó distinto de lo escrito (va en verde en la fila). */
  aviso: string | null;
};

const kg1 = (n: number) => n.toLocaleString('es-PE', { maximumFractionDigits: 1 });

export function interpretarFilaTraslado(v: Record<string, string>, ctx: ContextoImportTraslado): FilaTrasladoInterpretada {
  const errores: ErrorColumna[] = [];
  const mal = (columna: string, mensaje: string) => { if (!errores.some((e) => e.columna === columna)) errores.push({ columna, mensaje }); };
  const nombre = (id: number) => ctx.bodegas.find((b) => b.id === id)?.nombre ?? 'esa bodega';

  const bodega = (texto: string, columna: string, que: string) => {
    const t = normalizarTexto(texto);
    if (!t) { mal(columna, `Falta la bodega de ${que}.`); return 0; }
    const b = ctx.bodegas.find((x) => normalizarTexto(x.nombre) === t || normalizarTexto(x.codigo) === t);
    if (!b) { mal(columna, `No existe la bodega «${texto}». Elíjala de la lista.`); return 0; }
    if (!b.activo) { mal(columna, `La bodega ${b.nombre} está desactivada.`); return 0; }
    return b.id;
  };
  const origen = bodega(v.origen ?? '', 'origen', 'origen');
  const destino = bodega(v.destino ?? '', 'destino', 'destino');
  if (origen && destino && origen === destino) mal('destino', 'El origen y el destino no pueden ser la misma bodega.');

  /* La fecha en que ocurrió: obligatoria y de hoy hacia atrás. */
  let fecha: string | null = null;
  if (!v.fecha?.trim()) mal('fecha', 'Falta la fecha de traslado: el día en que salió el camión (DD/MM/AAAA).');
  else {
    fecha = leerFecha(v.fecha);
    if (!fecha) mal('fecha', `«${v.fecha}» no es una fecha: escríbala como DD/MM/AAAA.`);
    else if (fecha > ctx.hoy) {
      mal('fecha', `La fecha de traslado (${v.fecha}) es futura. Aquí se registran traslados que ya ocurrieron: ponga la de hoy o una anterior. ` +
        'Un traslado que todavía no sale se pide desde «Nuevo traslado».');
    }
  }
  const guia = (v.guia ?? '').trim();
  if (guia.length > 40) mal('guia', 'El número de guía pasa de 40 caracteres: revíselo.');
  if ((v.observaciones ?? '').length > 200) mal('observaciones', 'Las observaciones pasan de 200 caracteres: acórtelas.');

  /* ---- El pallet ---- */
  const codigo = normalizarCodigo(v.codigo_pallet ?? '');
  let linea: LineaTraslado | null = null;
  let aviso: string | null = null;
  if (!codigo) mal('codigo_pallet', 'Falta el código de pallet.');
  else {
    const ids = ctx.lotes.get(codigo) ?? [];
    if (!ids.length) mal('codigo_pallet', `No existe ningún pallet con el código ${codigo}. Cópielo de la hoja «Pallets disponibles».`);
    else if (origen) {
      const enOrigen = ids.filter((id) => (ctx.stock.get(`${id}-${origen}`)?.fisico_kg ?? 0) > 0.001);
      if (enOrigen.length === 0) {
        //  ¿Dónde está, entonces? Se dice, para corregir la bodega sin buscar.
        const donde = [...ctx.stock.values()].filter((s) => ids.includes(s.lote_id) && s.fisico_kg > 0.001).map((s) => nombre(s.almacen_id));
        mal('codigo_pallet', donde.length
          ? `El pallet ${codigo} no está en ${nombre(origen)}: está en ${[...new Set(donde)].join(', ')}.`
          : `El pallet ${codigo} no tiene stock en ninguna bodega.`);
      } else if (enOrigen.length > 1 && ctx.alias.has(codigo)) {
        mal('codigo_pallet', `No existe el pallet ${codigo} y en ${nombre(origen)} hay ${enOrigen.length} con su número (${ctx.alias.get(codigo)!.join(', ')}): ponga el código de la hoja «Pallets disponibles».`);
      } else if (enOrigen.length > 1) {
        mal('codigo_pallet', `Hay ${enOrigen.length} pallets con el código ${codigo} en ${nombre(origen)}: trasládelos desde «Nuevo traslado», donde se distinguen.`);
      } else {
        const s = ctx.stock.get(`${enOrigen[0]}-${origen}`)!;
        /* Dany 30/11: el traslado ya ocurrió, así que cuenta lo que hay en el
           origen, apartado o no: lo apartado viaja con su reserva (097). */
        const dispB = s.fisico_bultos;
        const porBulto = kgPorBulto(s);
        let bultos = v.bultos?.trim() ? leerNumero(v.bultos) : NaN;
        let kilos = v.kilos?.trim() ? leerNumero(v.kilos) : NaN;
        if (v.bultos?.trim() && Number.isNaN(bultos)) mal('bultos', `«${v.bultos}» no es un número.`);
        if (v.kilos?.trim() && Number.isNaN(kilos)) mal('kilos', `«${v.kilos}» no es un número.`);
        /* Lo vacío se completa: sin nada, va todo lo disponible; con solo
           bultos, los kilos salen de los kilos por bulto reales del pallet; con
           solo kilos, los bultos que corresponden. */
        if (!v.bultos?.trim() && !v.kilos?.trim()) {
          bultos = dispB;
          kilos = s.fisico_kg;
        } else if (v.bultos?.trim() && !v.kilos?.trim() && !Number.isNaN(bultos)) {
          kilos = bultos === s.fisico_bultos ? s.fisico_kg : bultos * porBulto;
        } else if (!v.bultos?.trim() && v.kilos?.trim() && !Number.isNaN(kilos)) {
          bultos = Math.max(1, Math.round(kilos / (porBulto || 1)));
        }
        /* Dany 30/12 · Su Excel saca los bultos de kilos ÷ kg por bulto, y un
           pallet con un saco a medias da 56.5: si los kilos son los del pallet
           entero en el origen, va entero, con sus bultos del sistema. */
        if (!Number.isNaN(bultos) && !Number.isInteger(bultos) && !Number.isNaN(kilos) && Math.abs(kilos - s.fisico_kg) < 0.5) {
          aviso = `${AVISO_ENTERO}${kg1(s.fisico_kg)} kg = el pallet entero en ${nombre(origen)}, que en el sistema son ${dispB} bultos (no ${v.bultos}).`;
          bultos = dispB;
          kilos = s.fisico_kg;
        }
        //  No pudo trasladarse antes de existir.
        const fp = ctx.produccion.get(s.lote_id);
        if (fecha && fp && fecha < fp) {
          mal('fecha', `El pallet ${codigo} se produjo el ${fp.split('-').reverse().join('/')}: no pudo trasladarse antes (${v.fecha}).`);
        }
        if (!Number.isNaN(bultos) && !Number.isNaN(kilos)) {
          linea = { lote_id: s.lote_id, bultos, peso_kg: Math.round(kilos * 1000) / 1000 };
          const p = problemaLinea(linea, origen, ctx, nombre(origen), { yaHecho: true });
          if (p) {
            const columna = p.campo === 'pallet' ? 'codigo_pallet' : p.campo;
            mal(columna, p.mensaje + (p.campo !== 'pallet' ? ` En ${nombre(origen)}: ${dispB} bultos · ${kg1(s.fisico_kg)} kg.` : ''));
          }
        }
      }
    }
  }

  return { origen_id: origen, destino_id: destino, fecha, guia: guia || null, observaciones: v.observaciones?.trim() || null, linea, errores, aviso };
}

export type FilaGuardadaT = {
  id: number; importacion_id: number; fila: number; datos: Record<string, string>;
  errores: ErrorColumna[]; estado: EstadoFila; resultado: string | null;
};

export function revisarConjuntoTraslados(filas: FilaGuardadaT[], ctx: ContextoImportTraslado, forzar: Set<number> = new Set()) {
  /* La misma fila copiada dos veces (mismo pallet, viaje y cantidad) es un
     error de copia. El mismo código con otra cantidad u otra guía, no: un
     pallet a granel del inventario inicial (RT H05 26 001 = 665 bultos) sale
     en varias guías (Dany 30/12); unirPartesDelPallet cuida que la suma quepa. */
  const copia = (d: Record<string, string>) => [d.codigo_pallet, d.origen, d.destino, d.fecha, d.guia, d.bultos, d.kilos]
    .map((x) => normalizarTexto(String(x ?? ''))).join('|');
  const primera = new Map<string, number>();
  for (const f of [...filas].filter((x) => x.estado !== 'descartada' && x.estado !== 'fallida').sort((a, b) => a.fila - b.fila)) {
    const c = normalizarCodigo(f.datos.codigo_pallet ?? '');
    if (c && !primera.has(copia(f.datos))) primera.set(copia(f.datos), f.fila);
  }
  const revisar = filas.filter((f) => ['valida', 'con_error'].includes(f.estado) || forzar.has(f.id));
  const items = revisar.map((f) => {
    const i = interpretarFilaTraslado(f.datos, ctx);
    const c = normalizarCodigo(f.datos.codigo_pallet ?? '');
    const pri = primera.get(copia(f.datos));
    if (c && pri !== undefined && pri !== f.fila && !i.errores.some((e) => e.columna === 'codigo_pallet')) {
      i.errores.unshift({ columna: 'codigo_pallet', mensaje: `La fila ${pri} de este archivo ya trae el pallet ${c} con la misma cantidad, guía y fecha: está repetida.` });
    }
    return { f, i };
  });
  const partes = unirPartesDelPallet(items, ctx);
  const cambiadas: FilaGuardadaT[] = [];
  for (const { f, i } of items) {
    const errores = partes.errores.get(f) ?? i.errores;
    const estado: EstadoFila = errores.length ? 'con_error' : 'valida';
    const previo = forzar.has(f.id) || AVISOS_REVISION.some((a) => f.resultado?.startsWith(a)) ? null : f.resultado;
    const aviso = [partes.avisos.get(f), errores.length ? null : i.aviso].filter(Boolean).join(' ');
    const resultado = aviso || previo;
    if (estado !== f.estado || JSON.stringify(errores) !== JSON.stringify(f.errores) || resultado !== f.resultado || forzar.has(f.id)) {
      cambiadas.push({ ...f, errores, estado, resultado });
    }
  }
  return cambiadas;
}

/** Así empieza el aviso de una fila que es parte de un pallet unido: se rehace en cada revisión. */
export const AVISO_PARTES = 'Parte del pallet ';
/** Aviso de un pallet que sale en varios viajes del mismo archivo. */
export const AVISO_VIAJES = 'Mismo pallet en varios viajes: ';
/** Aviso de bultos con decimales que eran el pallet entero. */
export const AVISO_ENTERO = 'Va entero: ';
const AVISOS_REVISION = [AVISO_PARTES, AVISO_VIAJES, AVISO_ENTERO];

export type PalletUnido<T> = { filas: T[]; i: FilaTrasladoInterpretada; linea: LineaTraslado };

/**
 * Las filas sin error que caen en el mismo pallet del sistema (partes de
 * varias fechas, Dany 27/12) se juntan en una línea con la suma si van en el
 * mismo viaje. En viajes distintos (otra guía, Dany 30/12) cada viaje lleva
 * su línea, y lo que suman todos tiene que caber en el origen; si no, todas
 * las filas del pallet quedan con el error.
 */
export function unirPartesDelPallet<T extends { fila: number; datos: Record<string, string> }>(
  items: { f: T; i: FilaTrasladoInterpretada }[], ctx: ContextoImportTraslado,
) {
  const nombre = (id: number) => ctx.bodegas.find((b) => b.id === id)?.nombre ?? 'esa bodega';
  const viaje = (i: FilaTrasladoInterpretada) => `${i.destino_id}-${i.fecha}-${(i.guia ?? '').toUpperCase()}`;
  const grupos = new Map<string, { f: T; i: FilaTrasladoInterpretada }[]>();
  for (const x of items) {
    if (x.i.errores.length || !x.i.linea) continue;
    const k = `${x.i.linea.lote_id}-${x.i.origen_id}|${viaje(x.i)}`;
    grupos.set(k, [...(grupos.get(k) ?? []), x]);
  }
  const unidos: PalletUnido<T>[] = [];
  const errores = new Map<T, ErrorColumna[]>();
  const avisos = new Map<T, string>();
  for (const g of grupos.values()) {
    g.sort((a, b) => a.f.fila - b.f.fila);
    const base = g[0];
    const s = ctx.stock.get(`${base.i.linea!.lote_id}-${base.i.origen_id}`);
    const real = s?.codigo_pallet ?? 'el mismo pallet';
    if (g.length === 1) {
      if (ctx.alias.has(normalizarCodigo(base.f.datos.codigo_pallet ?? ''))) {
        avisos.set(base.f, `${AVISO_PARTES}${real}: así figura en el sistema (mismo número). Se traslada desde ese pallet.`);
      }
      unidos.push({ filas: [base.f], i: base.i, linea: base.i.linea! });
      continue;
    }
    const filasTxt = g.map((x) => x.f.fila).join(' y ');
    const linea: LineaTraslado = {
      lote_id: base.i.linea!.lote_id,
      bultos: g.reduce((t, x) => t + x.i.linea!.bultos, 0),
      peso_kg: Math.round(g.reduce((t, x) => t + x.i.linea!.peso_kg, 0) * 1000) / 1000,
    };
    const p = problemaLinea(linea, base.i.origen_id, ctx, nombre(base.i.origen_id), { yaHecho: true });
    if (p) {
      const columna = p.campo === 'pallet' ? 'codigo_pallet' : p.campo;
      for (const x of g) {
        errores.set(x.f, [{ columna, mensaje: `Las filas ${filasTxt} son partes del pallet ${real} y juntas suman ${linea.bultos} bultos · ${kg1(linea.peso_kg)} kg. ${p.mensaje}` +
          (s ? ` En ${nombre(base.i.origen_id)}: ${s.fisico_bultos} bultos · ${kg1(s.fisico_kg)} kg.` : '') }]);
      }
      continue;
    }
    const entero = s && linea.bultos === s.fisico_bultos ? ' (el pallet entero)' : '';
    for (const x of g) {
      avisos.set(x.f, `${AVISO_PARTES}${real}: en el sistema es uno solo. Las filas ${filasTxt} se trasladan juntas, ${linea.bultos} bultos · ${kg1(linea.peso_kg)} kg${entero}.`);
    }
    unidos.push({ filas: g.map((x) => x.f), i: base.i, linea });
  }

  //  El mismo pallet en varios viajes: entre todos no puede salir más de lo que hay.
  const porPallet = new Map<string, PalletUnido<T>[]>();
  for (const u of unidos) {
    const k = `${u.linea.lote_id}-${u.i.origen_id}`;
    porPallet.set(k, [...(porPallet.get(k) ?? []), u]);
  }
  for (const vs of porPallet.values()) {
    if (vs.length < 2) continue;
    const origen = vs[0].i.origen_id;
    const s = ctx.stock.get(`${vs[0].linea.lote_id}-${origen}`);
    const real = s?.codigo_pallet ?? 'el mismo pallet';
    const filas = vs.flatMap((u) => u.filas).sort((a, b) => a.fila - b.fila);
    const filasTxt = filas.map((f) => f.fila).join(', ');
    const total: LineaTraslado = {
      lote_id: vs[0].linea.lote_id,
      bultos: vs.reduce((t, u) => t + u.linea.bultos, 0),
      peso_kg: Math.round(vs.reduce((t, u) => t + u.linea.peso_kg, 0) * 1000) / 1000,
    };
    const p = problemaLinea(total, origen, ctx, nombre(origen), { yaHecho: true });
    if (p) {
      const columna = p.campo === 'pallet' ? 'codigo_pallet' : p.campo;
      for (const f of filas) {
        errores.set(f, [{ columna, mensaje: `El pallet ${real} sale en ${vs.length} viajes de este archivo (filas ${filasTxt}) y entre todos suman ${total.bultos} bultos · ${kg1(total.peso_kg)} kg. ${p.mensaje}` +
          (s ? ` En ${nombre(origen)}: ${s.fisico_bultos} bultos · ${kg1(s.fisico_kg)} kg.` : '') }]);
        avisos.delete(f);
      }
      unidos.splice(0, unidos.length, ...unidos.filter((u) => !vs.includes(u)));
      continue;
    }
    for (const f of filas) {
      const antes = avisos.get(f);
      avisos.set(f, `${AVISO_VIAJES}${real} sale en ${vs.length} viajes de este archivo (filas ${filasTxt}), en total ${total.bultos} bultos · ${kg1(total.peso_kg)} kg` +
        (s ? ` de los ${s.fisico_bultos} bultos que hay en ${nombre(origen)}.` : '.') + (antes ? ` ${antes}` : ''));
    }
  }
  return { unidos, errores, avisos };
}

export async function revisarImportacionTraslados(supabase: ClienteBase, importacionId: number, forzar: Set<number> = new Set()) {
  const { data: filas, error } = await supabase
    .from('importaciones_excel_filas').select('id, importacion_id, fila, datos, errores, estado, resultado')
    .eq('importacion_id', importacionId).order('fila');
  if (error) return { ok: false as const, mensaje: 'No se pudieron leer las filas de la importación.' };
  const lista = (filas ?? []) as unknown as FilaGuardadaT[];
  const ctx = await cargarContextoImport(supabase, lista.map((f) => f.datos.codigo_pallet ?? ''));
  //  Solo en las filas que siguen como se leyeron: una tanda puede estar registrándolas (07/12).
  const leido = new Map(lista.map((f) => [f.id, String(f.estado)]));
  return guardarRevision(supabase, revisarConjuntoTraslados(lista, ctx, forzar), leido);
}
