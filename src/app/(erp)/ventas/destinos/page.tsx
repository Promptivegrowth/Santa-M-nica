/**
 * ============================================================================
 *  DESTINOS · el maestro de puertos de destino (Isaac 03/12, migración 106)
 * ============================================================================
 *  «¿Cómo se hace para agregar puertos de destino?» Antes solo se podía desde
 *  «＋ Otro destino…» del formulario de venta, y la tabla de Configuración
 *  era de lectura y solo para Gerencia y Operaciones. Aquí la mantienen los
 *  mismos roles que agregan destinos al cotizar: Gerencia, Operaciones,
 *  Comercial y Comex. Configuración › Maestros › Destinos trae a esta misma
 *  pantalla.
 * ============================================================================
 */
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { CabeceraPagina } from '@/components/ui/Pagina';
import { traerTodo } from '@/lib/traerTodo';
import { puedeVender, type Rol } from '@/lib/navegacion';
import { GestionDestinos, type FilaDestino } from './GestionDestinos';

export const metadata: Metadata = { title: 'Destinos' };
export const dynamic = 'force-dynamic';

/** Cuántas filas de cada destino hay en una tabla. */
async function usosPorDestino(
  supabase: Awaited<ReturnType<typeof crearClienteServidor>>,
  tabla: 'cotizaciones' | 'pedidos' | 'embarques',
): Promise<Map<number, number>> {
  const filas = await traerTodo<{ destino_id: number }>((d, h) => supabase
    .from(tabla).select('destino_id').not('destino_id', 'is', null).order('id').range(d, h));
  const mapa = new Map<number, number>();
  for (const f of filas) mapa.set(Number(f.destino_id), (mapa.get(Number(f.destino_id)) ?? 0) + 1);
  return mapa;
}

export default async function PaginaDestinos() {
  const usuario = await obtenerUsuarioActual();
  const rol = (usuario?.rol ?? 'consulta') as Rol;
  if (!puedeVender(rol) && rol !== 'consulta') redirect('/panel');

  const supabase = await crearClienteServidor();
  const [{ data: destinos }, cot, ped, emb] = await Promise.all([
    supabase.from('destinos').select('id, puerto, pais, activo').order('activo', { ascending: false }).order('puerto'),
    usosPorDestino(supabase, 'cotizaciones'),
    usosPorDestino(supabase, 'pedidos'),
    usosPorDestino(supabase, 'embarques'),
  ]);

  const filas: FilaDestino[] = (destinos ?? []).map((d) => ({
    id: Number(d.id),
    puerto: String(d.puerto),
    pais: String(d.pais ?? ''),
    activo: Boolean(d.activo),
    cotizaciones: cot.get(Number(d.id)) ?? 0,
    pedidos: ped.get(Number(d.id)) ?? 0,
    embarques: emb.get(Number(d.id)) ?? 0,
  }));

  return (
    <>
      <CabeceraPagina
        titulo="Destinos"
        descripcion="Los puertos de destino que se eligen al cotizar, al registrar un pedido y al programar un embarque. Agregue los nuevos con «Nuevo destino»; inactive los que ya no se usan para que no aparezcan en las opciones."
      />
      <GestionDestinos filas={filas} editable={puedeVender(rol)} />
    </>
  );
}
