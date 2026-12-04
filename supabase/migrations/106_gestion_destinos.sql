-- =====================================================================
--  106 · Maestro de destinos: editar, activar/inactivar y eliminar (Isaac 03/12)
-- =====================================================================
--  «Los Destinos, que permita agregar los nuevos con un botón + y que
--  también permita eliminar, también inactivar para que no aparezcan en
--  las opciones.»
--
--  Agregar ya existía (registrar_destino, 085) para Gerencia, Operaciones,
--  Comercial y Comex. La tabla solo la escribían Gerencia y Operaciones
--  (política escritura_maestros), e Isaac es Comercial: por eso estas dos
--  funciones son SECURITY DEFINER y comprueban el rol ellas mismas, igual
--  que registrar_destino. La política de la tabla no se toca.
--
--  · destino_guardar: cambia puerto, país y/o activo. No deja dos destinos
--    con el mismo puerto y país (sin importar mayúsculas ni tildes).
--  · destino_eliminar: solo si NINGUNA cotización, pedido ni embarque lo
--    usa. Si lo usan, se explica cuántos y se pide inactivarlo: los
--    documentos ya emitidos deben seguir diciendo a dónde iban.
-- =====================================================================
begin;

create or replace function public.destino_guardar(
  p_id bigint, p_puerto text, p_pais text, p_activo boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_puerto text := regexp_replace(trim(coalesce(p_puerto, '')), '\s+', ' ', 'g');
  v_pais   text := regexp_replace(trim(coalesce(p_pais, '')), '\s+', ' ', 'g');
  d        destinos%rowtype;
  v_otro   bigint;
  v_cambios text[] := '{}';
begin
  if not puede('gerencia', 'operaciones', 'comercial', 'comex') then
    raise exception using errcode = '42501',
      message = 'Modificar destinos lo hacen Gerencia, Operaciones, Comercial o Comercio Exterior.';
  end if;

  select * into d from destinos where id = p_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'Ese destino ya no existe. Recargue la página.';
  end if;

  if length(v_puerto) < 2 then
    raise exception using errcode = 'P0001', message = 'Escriba el nombre del puerto o ciudad de destino.';
  end if;
  if length(v_puerto) > 80 then
    raise exception using errcode = 'P0001', message = 'El nombre del destino no puede pasar de 80 caracteres.';
  end if;
  if length(v_pais) < 2 then
    raise exception using errcode = 'P0001', message = 'Escriba el país del destino: sale en la proforma y en el contrato.';
  end if;
  if length(v_pais) > 60 then
    raise exception using errcode = 'P0001', message = 'El país no puede pasar de 60 caracteres.';
  end if;

  select id into v_otro from destinos
   where id <> p_id
     and clave_destino(puerto) = clave_destino(v_puerto)
     and clave_destino(pais) = clave_destino(v_pais)
   limit 1;
  if v_otro is not null then
    raise exception using errcode = 'P0001',
      message = format('Ya hay otro destino %s (%s) en la lista. Use ese, o elimine/inactive uno de los dos.', v_puerto, v_pais);
  end if;

  if d.puerto is distinct from v_puerto then v_cambios := v_cambios || format('puerto %s → %s', d.puerto, v_puerto); end if;
  if d.pais is distinct from v_pais then v_cambios := v_cambios || format('país %s → %s', d.pais, v_pais); end if;
  if d.activo is distinct from coalesce(p_activo, d.activo) then
    v_cambios := v_cambios || case when p_activo then 'activado' else 'inactivado' end;
  end if;
  if cardinality(v_cambios) = 0 then
    return jsonb_build_object('id', p_id, 'cambio', false);
  end if;

  update destinos
     set puerto = v_puerto, pais = v_pais, activo = coalesce(p_activo, activo)
   where id = p_id;

  perform registrar_evento('destinos', p_id, 'destino_modificado',
    format('Destino %s (%s): %s.', v_puerto, v_pais, array_to_string(v_cambios, ', ')), 'info', null);
  return jsonb_build_object('id', p_id, 'cambio', true);
end $function$;

create or replace function public.destino_eliminar(p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  d   destinos%rowtype;
  v_c int; v_p int; v_e int;
  v_usos text[] := '{}';
begin
  if not puede('gerencia', 'operaciones', 'comercial', 'comex') then
    raise exception using errcode = '42501',
      message = 'Eliminar destinos lo hacen Gerencia, Operaciones, Comercial o Comercio Exterior.';
  end if;

  select * into d from destinos where id = p_id for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'Ese destino ya no existe. Recargue la página.';
  end if;

  select count(*) into v_c from cotizaciones where destino_id = p_id;
  select count(*) into v_p from pedidos where destino_id = p_id;
  select count(*) into v_e from embarques where destino_id = p_id;
  if v_c > 0 then v_usos := v_usos || format('%s cotización(es)', v_c); end if;
  if v_p > 0 then v_usos := v_usos || format('%s pedido(s)', v_p); end if;
  if v_e > 0 then v_usos := v_usos || format('%s embarque(s)', v_e); end if;
  if cardinality(v_usos) > 0 then
    raise exception using errcode = 'P0001',
      message = format('%s no se puede eliminar: lo usan %s. Inactívelo y ya no aparecerá en las opciones.',
                       d.puerto, array_to_string(v_usos, ', '));
  end if;

  delete from destinos where id = p_id;
  perform registrar_evento('destinos', p_id, 'destino_eliminado',
    format('Se eliminó el destino %s (%s).', d.puerto, d.pais), 'info', null);
  return jsonb_build_object('id', p_id, 'eliminado', true);
end $function$;

revoke all on function public.destino_guardar(bigint, text, text, boolean) from public, anon;
revoke all on function public.destino_eliminar(bigint) from public, anon;
grant execute on function public.destino_guardar(bigint, text, text, boolean) to authenticated;
grant execute on function public.destino_eliminar(bigint) to authenticated;

commit;

select proname, prosecdef from pg_proc where proname in ('destino_guardar', 'destino_eliminar', 'registrar_destino') order by 1;
