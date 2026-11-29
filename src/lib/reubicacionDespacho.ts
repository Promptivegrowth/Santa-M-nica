/**
 * ============================================================================
 *  SANTA MÓNICA ES UN SOLO ALMACÉN DE SALIDA, TAMBIÉN AL DESPACHAR (Dany, 28/11)
 * ============================================================================
 *  Un contenedor de la planta se llena con pallets de Cámara 01, 02 y 03. Sin
 *  la 095 la base (ejecutar_despacho) descuenta todo de la cámara del
 *  embarque, así que justo antes de despachar lo que está en otra cámara de
 *  Santa Mónica pasa a la del embarque: salida e ingreso por traslado en el
 *  Kardex, con el N.º del packing, y sus reservas para este embarque van con
 *  los sacos.
 *
 *  Primero se PLANIFICA y se comprueba todo (planearReubicacion, que solo
 *  lee); si algo no cuadra no se mueve nada. Después se aplica.
 * ============================================================================
 */
import type { crearClienteServidor } from '@/lib/supabase/servidor';
import { cargarSalidas } from '@/lib/bodegasSalidaServidor';

type Cliente = Awaited<ReturnType<typeof crearClienteServidor>>;
const uno = <T = Record<string, unknown>>(v: unknown) => (Array.isArray(v) ? v[0] : v) as T | undefined;

/** Lo que salió de un pallet cuando no es todo lo cargado (el mismo dato que AjusteDespacho). */
type Ajuste = { lote_id: number; bultos: number; kg: number; motivo: string };

export type PasoReubicacion = {
  lote_id: number; pallet: string; desde: number; bultos: number; kg: number; costo: number; reservas: number[];
};
export type PlanReubicacion =
  | { ok: true; packing: string; destino: number; pasos: PasoReubicacion[] }
  | { ok: false; mensaje: string };

export async function planearReubicacion(supabase: Cliente, packingListId: number, efectivos: Ajuste[]): Promise<PlanReubicacion> {
  const { data: pk } = await supabase.from('packing_lists').select('codigo, embarque_id, embarques(almacen_id)').eq('id', packingListId).maybeSingle();
  const destino = Number(uno(pk?.embarques)?.almacen_id);
  const salidas = await cargarSalidas(supabase);
  const otras = salidas.grupo(destino).filter((a) => a !== destino);
  if (!pk || !otras.length) return { ok: true, packing: String(pk?.codigo ?? ''), destino, pasos: [] };

  const { data: lineas } = await supabase.from('packing_lineas')
    .select('lote_id, bultos, peso_neto_kg, lotes(codigo_pallet)').eq('packing_list_id', packingListId);
  const { data: delEmb } = await supabase.from('embarque_pedidos').select('pedido_id').eq('embarque_id', Number(pk.embarque_id));
  const pedidos = (delEmb ?? []).map((x) => Number(x.pedido_id));
  const { data: alms } = await supabase.from('almacenes').select('id, nombre').in('id', otras);
  const camara = (id: number) => String(alms?.find((a) => Number(a.id) === id)?.nombre ?? salidas.nombre(id));

  const pasos: PasoReubicacion[] = [];
  const problemas: string[] = [];
  for (const l of lineas ?? []) {
    const loteId = Number(l.lote_id);
    const pallet = String(uno(l.lotes)?.codigo_pallet ?? loteId);
    //  Lo que la base saca de la bodega del embarque (075): lo que salió y, si fue muestra o merma, también la diferencia.
    const a = efectivos.find((x) => x.lote_id === loteId);
    const saleTodo = !a || a.motivo === 'muestreo' || a.motivo === 'merma';
    let faltaB = saleTodo ? Number(l.bultos) : Number(a.bultos);
    let faltaKg = saleTodo ? Number(l.peso_neto_kg) : Number(a.kg);
    if (faltaB <= 0 && faltaKg <= 0.0005) continue;

    const { data: ex } = await supabase.from('existencias')
      .select('almacen_id, bultos, peso_neto_kg, costo_promedio').eq('lote_id', loteId).in('almacen_id', [destino, ...otras]).gt('bultos', 0);
    const aqui = (ex ?? []).find((x) => Number(x.almacen_id) === destino);
    faltaB -= Number(aqui?.bultos ?? 0);
    faltaKg -= Number(aqui?.peso_neto_kg ?? 0);
    if (faltaB <= 0 && faltaKg <= 0.001) continue;

    for (const x of (ex ?? []).filter((y) => Number(y.almacen_id) !== destino).sort((p, q) => Number(q.bultos) - Number(p.bultos))) {
      if (faltaB <= 0 && faltaKg <= 0.001) break;
      const todo = faltaB >= Number(x.bultos) || faltaKg >= Number(x.peso_neto_kg) - 0.001;
      const b = todo ? Number(x.bultos) : Math.max(1, faltaB);
      const kg = todo ? Number(x.peso_neto_kg) : Math.round(faltaKg * 1000) / 1000;
      const desde = Number(x.almacen_id);
      //  Lo apartado en esa cámara: lo de ESTE embarque viaja con los sacos; lo de otros pedidos tiene que seguir cubierto.
      const { data: rs } = await supabase.from('reservas')
        .select('id, peso_neto_kg, pedido_lineas(pedido_id)').eq('lote_id', loteId).eq('almacen_id', desde).in('estado', ['activa', 'en_preparacion']);
      const propias = (rs ?? []).filter((r) => pedidos.includes(Number(uno(r.pedido_lineas)?.pedido_id)));
      const ajenasKg = (rs ?? []).filter((r) => !propias.includes(r)).reduce((t, r) => t + Number(r.peso_neto_kg), 0);
      const propiasKg = propias.reduce((t, r) => t + Number(r.peso_neto_kg), 0);
      if (Number(x.peso_neto_kg) - kg < ajenasKg - 0.001) {
        problemas.push(`Del pallet ${pallet}, lo que queda en ${camara(desde)} está apartado para otro pedido y no alcanza para lo cargado.`);
      } else if (propiasKg > kg + 0.001) {
        problemas.push(`Del pallet ${pallet} se cargó menos de lo apartado para este embarque: cárguelo entero o ajuste la reserva antes de despachar.`);
      }
      pasos.push({ lote_id: loteId, pallet, desde, bultos: b, kg, costo: Number(x.costo_promedio ?? 0), reservas: propias.map((r) => Number(r.id)) });
      faltaB -= b;
      faltaKg -= kg;
    }
  }
  if (problemas.length) return { ok: false, mensaje: problemas.join(' ') };
  return { ok: true, packing: String(pk.codigo), destino, pasos };
}

export async function aplicarReubicacion(
  supabase: Cliente,
  packingListId: number,
  plan: Extract<PlanReubicacion, { ok: true }>,
  usuario: { id: string; rol: string }
): Promise<{ ok: true; movidos: number } | { ok: false; mensaje: string }> {
  if (!plan.pasos.length) return { ok: true, movidos: 0 };
  const mueveStock = ['gerencia', 'operaciones', 'almacen'].includes(usuario.rol);
  const mueveReservas = ['gerencia', 'operaciones'].includes(usuario.rol);
  if (!mueveStock || (plan.pasos.some((p) => p.reservas.length) && !mueveReservas)) {
    return {
      ok: false,
      mensaje: `Este contenedor lleva pallets de otra cámara de Santa Mónica (${[...new Set(plan.pasos.map((p) => p.pallet))].join(', ')}) ` +
        `que pasan a la cámara del embarque al despachar, y su rol no puede mover ${mueveStock ? 'lo apartado' : 'stock'}. Que lo despache Gerencia u Operaciones.`,
    };
  }

  const { data: alms } = await supabase.from('almacenes').select('id, nombre');
  const nombre = (id: number) => String(alms?.find((a) => Number(a.id) === id)?.nombre ?? '');
  const { data: camaras } = await supabase.from('camaras').select('id, almacen_id').eq('activo', true);
  const camaraDe = (a: number) => (camaras ?? []).find((c) => Number(c.almacen_id) === a)?.id ?? null;

  let movidos = 0;
  for (const p of plan.pasos) {
    const base = {
      lote_id: p.lote_id, bultos: p.bultos, peso_neto_kg: p.kg, costo_unitario: p.costo,
      documento_tipo: 'reubicacion_despacho', documento_id: packingListId, documento_ref: plan.packing, usuario_id: usuario.id,
    };
    const { error: e1 } = await supabase.from('movimientos').insert({
      ...base, tipo: 'traslado_salida', almacen_id: p.desde, camara_id: camaraDe(p.desde),
      observaciones: `Sale en el contenedor ${plan.packing}: pasa a ${nombre(plan.destino)}, de donde despacha el embarque`,
    });
    if (e1) return { ok: false, mensaje: `no se pudo pasar el pallet ${p.pallet} a ${nombre(plan.destino)} (${e1.message}).${movidos ? ` Ya se pasaron ${movidos}: vuelva a despachar.` : ''}` };
    const { error: e2 } = await supabase.from('movimientos').insert({
      ...base, tipo: 'traslado_ingreso', almacen_id: plan.destino, camara_id: camaraDe(plan.destino),
      observaciones: `Sale en el contenedor ${plan.packing}: viene de ${nombre(p.desde)}`,
    });
    if (e2) return { ok: false, mensaje: `el pallet ${p.pallet} quedó a medio pasar a ${nombre(plan.destino)} (${e2.message}). Avise a Sistemas.` };
    if (p.reservas.length) {
      const { error: e3 } = await supabase.from('reservas').update({ almacen_id: plan.destino }).in('id', p.reservas);
      if (e3) return { ok: false, mensaje: `el pallet ${p.pallet} pasó a ${nombre(plan.destino)} pero su reserva no (${e3.message}). Avise a Sistemas.` };
    }
    movidos++;
  }
  return { ok: true, movidos };
}
