-- ============================================================================
--  103 · PLANO DE ESTIBA Y CUBICAJE (Dany, 01/12)
-- ----------------------------------------------------------------------------
--  «Cambio de estiba de planos y cubicaje.»
--   · Cada contenedor lleva su tope de peso (tope_kg). En su Excel el límite
--     real es el peso —27 TM netas en un reefer de 40'—, no los sacos: 249 de
--     757 contenedores llevaron más de 22 × 61 = 1 342 sacos.
--   · Plantillas de contenedor en Configuración (40' y 20'): filas, sacos por
--     fila y tope. Las del 20' son un punto de partida: se corrigen ahí.
--   · plano_reemplazar(): cambia el plano entero en UNA transacción (antes se
--     borraba y se insertaba por separado: si fallaba lo segundo, el plano
--     quedaba vacío). SECURITY INVOKER: valen los permisos de plano_estiba.
-- ============================================================================

alter table packing_lists add column if not exists tope_kg numeric(12,3) not null default 27000
  check (tope_kg > 0);
comment on column packing_lists.tope_kg is 'Peso neto máximo que lleva este contenedor (cubicaje). 27 TM en un reefer de 40''.';

insert into parametros (clave, valor, tipo_dato, grupo, etiqueta, descripcion, unidad, editable_por) values
  ('contenedor_tope_kg', '27000', 'numero', 'logistica', 'Tope de peso por contenedor (40'')',
   'Peso neto máximo de un reefer de 40''. En el Excel de Almacén el 90 % de los contenedores va a 27 000 kg o menos.', 'kg', 'operaciones'),
  ('contenedor_20_filas', '11', 'numero', 'logistica', 'Filas por contenedor de 20''',
   'Plantilla del contenedor de 20'': la mitad de largo que el de 40''. Corríjalo con el plano real.', 'filas', 'operaciones'),
  ('contenedor_20_sacos_por_fila', '61', 'numero', 'logistica', 'Sacos por fila en contenedor de 20''',
   'Plantilla del contenedor de 20'': mismo ancho y alto que el de 40''. Corríjalo con el plano real.', 'sacos', 'operaciones'),
  ('contenedor_20_tope_kg', '27000', 'numero', 'logistica', 'Tope de peso por contenedor (20'')',
   'Peso neto máximo de un reefer de 20''. Corríjalo con lo que acepte la naviera.', 'kg', 'operaciones')
on conflict (clave) do nothing;

create or replace function public.plano_reemplazar(p_packing_list_id bigint, p_celdas jsonb)
returns integer
language plpgsql
set search_path to 'public'
as $function$
declare
  v_estado text;
  v_n int;
begin
  select estado::text into v_estado from packing_lists where id = p_packing_list_id for update;
  if v_estado is null then raise exception 'Ese packing list ya no existe.'; end if;
  if v_estado in ('cerrado', 'anulado') then
    raise exception 'El packing ya está %: su plano no se puede cambiar.', case v_estado when 'cerrado' then 'despachado' else 'anulado' end;
  end if;

  delete from plano_estiba where packing_list_id = p_packing_list_id;
  insert into plano_estiba (packing_list_id, lote_id, fila, sacos)
  select p_packing_list_id, (c->>'lote_id')::bigint, (c->>'fila')::int, sum((c->>'sacos')::int)
    from jsonb_array_elements(coalesce(p_celdas, '[]'::jsonb)) c
   where (c->>'sacos')::int > 0
   group by 2, 3;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;

revoke all on function public.plano_reemplazar(bigint, jsonb) from public, anon;
grant execute on function public.plano_reemplazar(bigint, jsonb) to authenticated, service_role;
