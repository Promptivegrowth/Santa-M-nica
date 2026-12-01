-- ============================================================================
--  101 · AJUSTE, MERMA, MUESTRA O REPROCESO DE UN PALLET ARMADO EN VARIAS FECHAS
-- ----------------------------------------------------------------------------
--  Dany (01/12): «este pallet tiene 50, solo está jalando de una fecha».
--  FL J24 26 33284 (34 sacos) y NU J25 26 33284 (16 sacos) son el mismo
--  pallet físico (ver src/lib/palletPartes.ts). La pantalla de ajustes ahora
--  lo muestra entero y reparte lo que sale entre sus partes; esta función
--  registra cada parte con stock_ajustar() en UNA transacción: o salen todas
--  o ninguna. Cada parte deja su propio movimiento en el Kardex, con su fecha.
--
--  p_partes: [{ "lote_id": 12886, "bultos": 34, "peso_kg": 1020 }, …]
--  Devuelve la lista de respuestas de stock_ajustar, en el mismo orden.
--  SECURITY INVOKER: los permisos los sigue revisando stock_ajustar.
-- ============================================================================
create or replace function public.stock_ajustar_partes(
  p_partes jsonb,
  p_almacen_id bigint,
  p_tipo tipo_movimiento,
  p_motivo_id bigint,
  p_detalle text,
  p_tocar_reservas boolean default false
) returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  p jsonb;
  v_salida jsonb := '[]'::jsonb;
begin
  if p_partes is null or jsonb_typeof(p_partes) <> 'array' or jsonb_array_length(p_partes) = 0 then
    raise exception 'No hay partes del pallet que registrar.';
  end if;
  for p in select value from jsonb_array_elements(p_partes) loop
    v_salida := v_salida || jsonb_build_array(stock_ajustar(
      (p->>'lote_id')::bigint, p_almacen_id, p_tipo,
      (p->>'bultos')::int, (p->>'peso_kg')::numeric,
      p_motivo_id, p_detalle, p_tocar_reservas));
  end loop;
  return v_salida;
end;
$function$;

revoke all on function public.stock_ajustar_partes(jsonb, bigint, tipo_movimiento, bigint, text, boolean) from public, anon;
grant execute on function public.stock_ajustar_partes(jsonb, bigint, tipo_movimiento, bigint, text, boolean) to authenticated, service_role;
