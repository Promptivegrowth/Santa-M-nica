'use server';

/**
 * ============================================================================
 *  DIVIDIR UN PALLET (088 · reunión con Dany, Almacén, 10/11)
 * ============================================================================
 *  Almacén separa parte de los sacos de un pallet y los arma en otro, con un
 *  número nuevo: para un despacho que no se lleva el pallet entero, o para
 *  reacomodar la cámara. Lo que queda en el original es su SALDO.
 *
 *  Todo lo importante lo hace la base: pallet_dividir() valida el rol, que el
 *  original quede con algo, que no se toque lo reservado ni un pallet en un
 *  packing o un traslado abierto o bloqueado por Calidad, y que el número
 *  nuevo no exista; crea el pallet hijo con la trazabilidad del original y
 *  escribe en el Kardex la salida y el ingreso por división. Aquí solo se
 *  traduce la respuesta.
 * ============================================================================
 */
import { revalidatePath } from 'next/cache';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { NOMBRE_ROL, type Rol } from '@/lib/navegacion';

const PUEDEN_DIVIDIR = ['gerencia', 'operaciones', 'almacen'];

export type DatosDivision = {
  lote_id: number;
  almacen_id: number;
  bultos: number;
  peso_kg: number;
  codigo_nuevo: string;
  detalle: string;
};

export type ResultadoDivision =
  | { ok: true; mensaje: string; lote_nuevo_id: number }
  | { ok: false; mensaje: string };

const kg = (n: number) => n.toLocaleString('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const bultos = (n: number) => `${n} bulto${n === 1 ? '' : 's'}`;

export async function dividirPallet(d: DatosDivision): Promise<ResultadoDivision> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión caducó. Vuelva a entrar.' };
  if (!PUEDEN_DIVIDIR.includes(usuario.rol)) {
    return { ok: false, mensaje: `${NOMBRE_ROL[usuario.rol as Rol] ?? 'Su rol'} no puede dividir pallets: lo hacen Almacén, Operaciones o Gerencia.` };
  }
  if (!d.lote_id || !d.almacen_id) return { ok: false, mensaje: 'Elija en qué bodega está el pallet que se divide.' };
  if (!Number.isInteger(d.bultos) || d.bultos <= 0) return { ok: false, mensaje: 'Los bultos que pasan al pallet nuevo van en número entero, más de cero.' };
  if (!(d.peso_kg > 0)) return { ok: false, mensaje: 'Indique los kilos que pasan al pallet nuevo (más de cero).' };
  if (!d.codigo_nuevo?.trim()) return { ok: false, mensaje: 'Escriba el N° de pallet del pallet nuevo.' };

  const supabase = await crearClienteServidor();
  const { data, error } = await supabase.rpc('pallet_dividir', {
    p_lote_id: d.lote_id,
    p_almacen_id: d.almacen_id,
    p_bultos: d.bultos,
    p_peso_kg: d.peso_kg,
    p_codigo_nuevo: d.codigo_nuevo,
    p_detalle: d.detalle?.trim() || null,
  });
  if (error) {
    //  Sin la migración 088 la función no existe: se dice en palabras.
    if (/pallet_dividir/.test(error.message) && /(find|exist|schema cache)/i.test(error.message)) {
      return { ok: false, mensaje: 'La división de pallets todavía no está activada en la base (migración 088). Avise a sistemas.' };
    }
    return { ok: false, mensaje: error.message };
  }

  const r = data as { documento: string; lote_nuevo_id: number; codigo_nuevo: string; pallet: string; almacen: string; bultos_quedan: number; kg_quedan: number };
  for (const ruta of ['/almacenes/existencias', '/almacenes/kardex', '/almacenes/movimientos', '/almacenes/valorizado', '/ventas/disponibilidad']) {
    revalidatePath(ruta);
  }
  revalidatePath(`/almacenes/lotes/${d.lote_id}`);

  return {
    ok: true,
    lote_nuevo_id: Number(r.lote_nuevo_id),
    mensaje: `${r.documento}: el pallet ${r.codigo_nuevo} nació con ${bultos(d.bultos)} · ${kg(d.peso_kg)} kg en ${r.almacen}. ` +
      `Al ${r.pallet} le quedan ${bultos(Number(r.bultos_quedan))} · ${kg(Number(r.kg_quedan))} kg (saldo).`,
  };
}

/* ==========================================================================
   PASAR EL SALDO A OTRO PALLET (102 · Dany, 01/12)
   «Saldos que quedan de pallets tomados para embarque, poderlos agregar a
   otro pallet nuevo ingresante.» Los sacos del saldo pasan a ser una parte
   del pallet que entra (mismo número, con la fecha y la trazabilidad del
   saldo). Lo valida y lo escribe pallet_pasar_saldo().
   ========================================================================== */
export type PalletDestino = {
  lote_id: number;
  pallet: string;
  almacen: string;
  bultos: number;
  kg: number;
  fecha: string;
};

/** Pallets del mismo producto y presentación, con stock, donde se puede sumar el saldo. */
export async function palletsParaSaldo(loteId: number, almacenId: number, texto: string): Promise<PalletDestino[]> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario || !PUEDEN_DIVIDIR.includes(usuario.rol)) return [];
  const limpio = texto.trim().replace(/[%,()]/g, ' ');
  const supabase = await crearClienteServidor();
  const [{ data: lote }, { data: camaras }] = await Promise.all([
    supabase.from('lotes').select('sku_presentacion_id').eq('id', loteId).maybeSingle(),
    supabase.from('camaras').select('almacen_id'),
  ]);
  if (!lote) return [];
  //  En la planta las cámaras son un solo lugar: el saldo puede ir a un pallet de otra cámara.
  const dePlanta = new Set((camaras ?? []).map((c) => Number(c.almacen_id)));
  const bodegas = dePlanta.has(almacenId) ? [...dePlanta] : [almacenId];

  let q = supabase
    .from('existencias')
    .select('lote_id, bultos, peso_neto_kg, almacenes(nombre), lotes!inner(codigo_pallet, fecha_produccion, sku_presentacion_id)')
    .eq('lotes.sku_presentacion_id', lote.sku_presentacion_id)
    .in('almacen_id', bodegas)
    .gt('bultos', 0)
    .neq('lote_id', loteId)
    .order('lote_id', { ascending: false })
    .limit(30);
  if (limpio.length >= 2) q = q.ilike('lotes.codigo_pallet', `%${limpio}%`);
  const { data } = await q;
  return (data ?? []).map((f) => {
    const l = (Array.isArray(f.lotes) ? f.lotes[0] : f.lotes) as { codigo_pallet: string; fecha_produccion: string } | null;
    const a = (Array.isArray(f.almacenes) ? f.almacenes[0] : f.almacenes) as { nombre: string } | null;
    return {
      lote_id: Number(f.lote_id),
      pallet: String(l?.codigo_pallet ?? ''),
      almacen: String(a?.nombre ?? ''),
      bultos: Number(f.bultos ?? 0),
      kg: Number(f.peso_neto_kg ?? 0),
      fecha: String(l?.fecha_produccion ?? ''),
    };
  });
}

export type DatosPasarSaldo = {
  lote_id: number;
  almacen_id: number;
  bultos: number;
  peso_kg: number;
  lote_destino: number;
  detalle: string;
};

export async function pasarSaldo(d: DatosPasarSaldo): Promise<ResultadoDivision> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión caducó. Vuelva a entrar.' };
  if (!PUEDEN_DIVIDIR.includes(usuario.rol)) {
    return { ok: false, mensaje: `${NOMBRE_ROL[usuario.rol as Rol] ?? 'Su rol'} no puede pasar saldos: lo hacen Almacén, Operaciones o Gerencia.` };
  }
  if (!d.lote_id || !d.almacen_id) return { ok: false, mensaje: 'Elija en qué bodega está el saldo.' };
  if (!d.lote_destino) return { ok: false, mensaje: 'Elija el pallet al que se suma el saldo.' };
  if (!Number.isInteger(d.bultos) || d.bultos <= 0) return { ok: false, mensaje: 'Los bultos que pasan van en número entero, más de cero.' };
  if (!(d.peso_kg > 0)) return { ok: false, mensaje: 'Indique los kilos que pasan (más de cero).' };

  const supabase = await crearClienteServidor();
  const { data, error } = await supabase.rpc('pallet_pasar_saldo', {
    p_lote_id: d.lote_id,
    p_almacen_id: d.almacen_id,
    p_bultos: d.bultos,
    p_peso_kg: d.peso_kg,
    p_lote_destino: d.lote_destino,
    p_detalle: d.detalle?.trim() || null,
  });
  if (error) {
    if (/pallet_pasar_saldo/.test(error.message) && /(find|exist|schema cache)/i.test(error.message)) {
      return { ok: false, mensaje: 'Pasar saldos todavía no está activado en la base (migración 102). Avise a sistemas.' };
    }
    return { ok: false, mensaje: error.message };
  }

  const r = data as { documento: string; pallet: string; destino: string; parte: string; lote_parte_id: number; nueva: boolean; almacen: string; bultos: number; kg: number; bultos_quedan: number; kg_quedan: number };
  for (const ruta of ['/almacenes/existencias', '/almacenes/kardex', '/almacenes/movimientos', '/almacenes/valorizado', '/almacenes/reservas', '/ventas/disponibilidad']) {
    revalidatePath(ruta);
  }
  revalidatePath(`/almacenes/lotes/${d.lote_id}`);
  revalidatePath(`/almacenes/lotes/${d.lote_destino}`);

  const queda = Number(r.bultos_quedan) > 0
    ? `Al ${r.pallet} le quedan ${bultos(Number(r.bultos_quedan))} · ${kg(Number(r.kg_quedan))} kg.`
    : `El ${r.pallet} queda en cero en esa bodega.`;
  return {
    ok: true,
    lote_nuevo_id: Number(r.lote_parte_id),
    mensaje: `${r.documento}: ${bultos(Number(r.bultos))} · ${kg(Number(r.kg))} kg pasaron al pallet ${r.destino} en ${r.almacen}, ` +
      `como su parte ${r.parte} (con la fecha de producción del saldo). ${queda}`,
  };
}
