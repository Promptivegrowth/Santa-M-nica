/**
 * ============================================================================
 *  SACOS ALTERNATIVOS EN LA COTIZACIÓN (096, Isaac 30/11)
 * ============================================================================
 *  El pedido ya guardaba los sacos alternativos (093). La cotización los
 *  guarda desde la 096, que agrega la misma columna a sus líneas. Mientras la
 *  096 no esté aplicada la opción no se ofrece y todo sigue como antes; en
 *  cuanto se aplique, se enciende sola, sin volver a publicar.
 * ============================================================================
 */
import type { SupabaseClient } from '@supabase/supabase-js';

/** ¿Las líneas de cotización ya tienen la columna de sacos alternativos (096)? */
export async function cotizacionConSacos(supabase: SupabaseClient): Promise<boolean> {
  const { error } = await supabase.from('cotizacion_lineas').select('sacos_alternativos_kg').limit(1);
  return !error;
}

/**
 * Lo que se guarda: sin repetidos, entre 0 y 100 kg, sin el peso de la propia
 * línea, de mayor a menor (igual que fijar_sacos_alternativos, 093). Sin
 * ninguno, null: la columna vacía significa «solo el saco de la línea».
 */
export function limpiarSacos(kg: unknown, base?: number): number[] | null {
  const lista = [...new Set((Array.isArray(kg) ? kg : [])
    .map((k) => Math.round(Number(k) * 100) / 100)
    .filter((k) => k > 0 && k <= 100 && k !== Math.round(Number(base ?? 0) * 100) / 100))]
    .sort((a, b) => b - a);
  return lista.length ? lista : null;
}
