/**
 * ============================================================================
 *  EQUIVALENTES DECLARADOS DE UN PRODUCTO (098, Isaac 30/11)
 * ============================================================================
 *  «Filete B» y «Filete L-P» son el mismo producto con otro nombre. Además de
 *  la regla de siempre (misma especie y mismo corte), un producto puede tener
 *  equivalentes DECLARADOS en su ficha, en los dos sentidos. Al comprometer,
 *  «Incluir SKU equivalentes» ofrece también sus pallets; la línea del pedido
 *  no cambia y la reserva anota qué se pidió y qué se apartó.
 *
 *  Mientras la 098 no esté en la base, esto devuelve vacío y todo sigue como
 *  antes.
 * ============================================================================
 */
import type { SupabaseClient } from '@supabase/supabase-js';

/** Los equivalentes declarados de cada producto (por id de SKU). */
export async function equivalentesDeclarados(supabase: SupabaseClient, skuIds: number[]): Promise<Map<number, number[]>> {
  const ids = [...new Set(skuIds.filter((x) => Number(x) > 0))];
  const mapa = new Map<number, number[]>();
  if (!ids.length) return mapa;
  const { data, error } = await supabase.from('skus').select('id, equivalentes').in('id', ids);
  if (error) return mapa;
  for (const s of (data ?? []) as { id: number; equivalentes: unknown }[]) {
    const lista = (Array.isArray(s.equivalentes) ? s.equivalentes : []).map(Number).filter((x) => x > 0);
    mapa.set(Number(s.id), lista);
  }
  return mapa;
}

/** ¿La base ya guarda equivalentes de producto (098)? */
export async function hayEquivalentesDeclarados(supabase: SupabaseClient): Promise<boolean> {
  const { error } = await supabase.from('skus').select('equivalentes').limit(1);
  return !error;
}
