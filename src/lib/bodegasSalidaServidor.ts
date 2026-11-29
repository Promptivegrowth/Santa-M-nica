import type { crearClienteServidor } from '@/lib/supabase/servidor';
import { armarSalidas, type Salidas } from '@/lib/bodegasSalida';

type Cliente = Awaited<ReturnType<typeof crearClienteServidor>>;

/** Los lugares de salida (Santa Mónica = sus tres cámaras; ver bodegasSalida.ts). */
export async function cargarSalidas(supabase: Cliente): Promise<Salidas> {
  const { data } = await supabase.from('almacenes').select('id, nombre, operador').order('orden').order('nombre');
  return armarSalidas((data ?? []).map((a) => ({ id: Number(a.id), nombre: String(a.nombre), operador: (a.operador as string) ?? null })));
}
