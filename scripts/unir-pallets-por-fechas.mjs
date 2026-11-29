/* Une en la cámara de su última parte los pallets armados en varias fechas que quedaron
   partidos entre cámaras de la planta (Dany 28/11). Sin --aplicar solo muestra.
   Uso: node --env-file=.env.local scripts/unir-pallets-por-fechas.mjs [--aplicar] */
import { createClient } from '@supabase/supabase-js';
const APLICAR = process.argv.includes('--aplicar');
const USUARIO = 'fb294491-1861-46f0-935f-c3268c452262';
const s = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const PLANTA = new Set([1, 2, 3]);
const NOMBRE = { 1: 'Santa Mónica · Cámara 01', 2: 'Santa Mónica · Cámara 02', 3: 'Santa Mónica · Cámara 03' };
const RE = /^[A-Z]+\s+[A-Z]{1,2}\d{1,2}\s+(\d{2})\s+(\d{4,6})$/;
const ex = [];
for (let i = 0; ; i += 1000) {
  const { data, error } = await s.from('existencias').select('lote_id, almacen_id, camara_id, bultos, peso_neto_kg, costo_promedio, lotes(codigo_pallet, fecha_produccion, sku_presentacion_id)').gt('bultos', 0).order('lote_id').order('almacen_id').range(i, i + 999);
  if (error) throw error; ex.push(...data); if (data.length < 1000) break;
}
const g = new Map();
for (const e of ex) {
  if (!PLANTA.has(e.almacen_id)) continue;
  const m = RE.exec(e.lotes.codigo_pallet.trim().toUpperCase()); if (!m) continue;
  const k = `${m[1]} ${m[2]}|${e.lotes.sku_presentacion_id}`;
  (g.get(k) ?? g.set(k, []).get(k)).push(e);
}
const ops = []; const saltados = [];
for (const [k, v] of g) {
  if (new Set(v.map((x) => x.almacen_id)).size < 2) continue;
  const ultima = [...v].sort((a, b) => b.lotes.fecha_produccion.localeCompare(a.lotes.fecha_produccion) || b.lote_id - a.lote_id)[0];
  const destino = ultima.almacen_id;
  for (const x of v) {
    if (x.almacen_id === destino) continue;
    const [{ data: res }, { data: pk }, { data: tr }, { data: bl }] = await Promise.all([
      s.from('reservas').select('id').eq('lote_id', x.lote_id).in('estado', ['activa', 'en_preparacion']),
      s.from('packing_lineas').select('id, packing_lists!inner(estado)').eq('lote_id', x.lote_id).in('packing_lists.estado', ['abierto', 'en_carga']),
      s.from('traslado_lineas').select('id, traslados!inner(estado)').eq('lote_id', x.lote_id).in('traslados.estado', ['borrador', 'autorizado', 'en_transito']),
      s.from('v_stock_lote').select('bloqueado_kg').eq('lote_id', x.lote_id).eq('almacen_id', x.almacen_id),
    ]);
    const porQue = res?.length ? 'tiene reservas' : pk?.length ? 'está en un packing abierto' : tr?.length ? 'está en un traslado' : bl?.some((b) => Number(b.bloqueado_kg) > 0) ? 'bloqueado por Calidad' : null;
    if (porQue) { saltados.push(`${x.lotes.codigo_pallet}: ${porQue}`); continue; }
    ops.push({ x, destino, ultima });
  }
}
for (const { x, destino, ultima } of ops)
  console.log(`${x.lotes.codigo_pallet.padEnd(17)} ${String(x.bultos).padStart(3)} b ${String(x.peso_neto_kg).padStart(6)} kg  ${NOMBRE[x.almacen_id]} → ${NOMBRE[destino]}  (última parte ${ultima.lotes.codigo_pallet})`);
console.log(`\n${ops.length} partes a mover, ${ops.reduce((t, o) => t + Number(o.x.peso_neto_kg), 0)} kg. Saltados: ${saltados.join(' · ') || 'ninguno'}`);
if (!APLICAR) process.exit(0);
let hechos = 0;
for (const { x, destino, ultima } of ops) {
  const base = { lote_id: x.lote_id, bultos: x.bultos, peso_neto_kg: x.peso_neto_kg, costo_unitario: x.costo_promedio,
    documento_tipo: 'completar_pallet', documento_ref: `UNIR-${x.lote_id}`, usuario_id: USUARIO };
  const { error: e1 } = await s.from('movimientos').insert({ ...base, tipo: 'traslado_salida', almacen_id: x.almacen_id, camara_id: x.camara_id,
    observaciones: `Pallet armado en varias fechas (Dany 28/11): esta parte pasa a ${NOMBRE[destino]}, donde está su última parte ${ultima.lotes.codigo_pallet}` });
  if (e1) { console.log('FALLÓ salida', x.lotes.codigo_pallet, e1.message); break; }
  const { error: e2 } = await s.from('movimientos').insert({ ...base, tipo: 'traslado_ingreso', almacen_id: destino, camara_id: destino,
    observaciones: `Pallet armado en varias fechas (Dany 28/11): viene de ${NOMBRE[x.almacen_id]} a juntarse con ${ultima.lotes.codigo_pallet}` });
  if (e2) { console.log('FALLÓ ingreso (¡la salida sí quedó!)', x.lotes.codigo_pallet, e2.message); break; }
  hechos++;
}
console.log(`Aplicadas ${hechos} de ${ops.length}.`);
