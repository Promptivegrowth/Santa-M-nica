-- ============================================================================
--  097 · TRASLADO YA HECHO: LO APARTADO VIAJA CON SU RESERVA (Dany, 30/11)
-- ============================================================================
--  La importación «SantaMonica_Plantilla_Traslados_28-11» rechazaba 21 pallets
--  FD de Cámara 02 a Depsa: «apartado entero para pedidos» (SM26-394). Pero el
--  traslado ya ocurrió el 28/11: los pallets están en Depsa. Ahora
--  traslado_registrar_hecho marca el traslado como consolidación de los
--  pedidos que tenían esos pallets apartados en el origen, y la reserva se
--  muda con el pallet al destino (traslado_aceptar, 020/069).
--
--  Solo cambia traslado_registrar_hecho (misma firma). Re-ejecutable.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.traslado_registrar_hecho(p_origen bigint, p_destino bigint, p_fecha date, p_guia text, p_observaciones text, p_lineas jsonb, p_importacion_id bigint DEFAULT NULL::bigint, p_filas bigint[] DEFAULT NULL::bigint[])
 RETURNS TABLE(id_traslado bigint, numero_traslado text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_hoy     date := (now() at time zone 'America/Lima')::date;
  v_anio    int  := extract(year from v_hoy)::int;
  v_id      bigint;
  v_numero  text;
  v_origen  text;
  v_destino text;
  v_archivo text;
  v_n       int;
  v_pedidos bigint[];
  v_quien   text;
begin
  if not puede('gerencia'::rol_usuario, 'operaciones'::rol_usuario) then
    raise exception 'Los traslados ya hechos los registran Gerencia u Operaciones. Almacén deja la importación «Lista para validar» y se les avisa.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_fecha is null then
    raise exception 'Falta la fecha del traslado: el día en que salió el camión.';
  end if;
  if p_fecha > v_hoy then
    raise exception 'La fecha del traslado (%) es futura. Aquí se registran traslados que ya ocurrieron: ponga la fecha de hoy o una anterior.',
      to_char(p_fecha, 'DD/MM/YYYY');
  end if;
  if p_origen = p_destino then
    raise exception 'El origen y el destino no pueden ser la misma bodega.';
  end if;
  if p_lineas is null or jsonb_typeof(p_lineas) <> 'array' or jsonb_array_length(p_lineas) = 0 then
    raise exception 'El traslado no lleva ningún pallet.';
  end if;

  select nombre into v_origen  from almacenes where id = p_origen  and activo;
  select nombre into v_destino from almacenes where id = p_destino and activo;
  if v_origen is null or v_destino is null then
    raise exception 'La bodega de origen o la de destino no existe o está desactivada.';
  end if;
  if p_importacion_id is not null then
    select archivo into v_archivo from importaciones_excel where id = p_importacion_id;
  end if;

  /* ---- Cabecera y líneas, en borrador (como cualquier traslado) ---- */
  v_numero := format('TRAS-%s-%s', v_anio, lpad(siguiente_correlativo('TRAS', v_anio)::text, 4, '0'));
  insert into traslados (numero, almacen_origen_id, almacen_destino_id, estado, guia_numero,
                         fecha_traslado, observaciones, creado_por)
  values (v_numero, p_origen, p_destino, 'borrador', nullif(btrim(p_guia), ''),
          p_fecha, nullif(btrim(p_observaciones), ''), auth.uid())
  returning id into v_id;

  insert into traslado_lineas (traslado_id, lote_id, bultos_enviados, peso_enviado_kg)
  select v_id, x.lote_id, x.bultos, x.peso_kg
    from jsonb_to_recordset(p_lineas) as x(lote_id bigint, bultos int, peso_kg numeric);
  get diagnostics v_n = row_count;

  /*
   * 097 · LO APARTADO VIAJA CON EL PALLET (Dany, 30/11).
   * Este traslado ya ocurrió: los pallets ESTÁN en el destino. Si estaban
   * apartados para pedidos, la reserva tiene que irse con ellos —si no, el
   * pedido quedaría apartando en el origen un stock que ya no está—. Se
   * marca el traslado como consolidación de esos pedidos: el despacho deja
   * salir lo apartado y al aceptar se mudan sus reservas (020/069).
   */
  select array_agg(distinct pl.pedido_id), string_agg(distinct coalesce(p.numero_proforma, '(sin número)'), ', ')
    into v_pedidos, v_quien
    from traslado_lineas tl
    join reservas r on r.lote_id = tl.lote_id and r.almacen_id = p_origen
                   and r.estado in ('activa', 'en_preparacion')
    join pedido_lineas pl on pl.id = r.pedido_linea_id
    left join pedidos p on p.id = pl.pedido_id
   where tl.traslado_id = v_id;
  if v_pedidos is not null then
    update traslados set consolida_pedidos = v_pedidos where id = v_id;
  end if;

  /* ---- El circuito de siempre, de una vez ---- */
  perform traslado_autorizar(v_id);
  perform traslado_despachar(v_id, nullif(btrim(p_guia), ''));
  perform traslado_aceptar(v_id);

  perform registrar_evento('traslados', v_id, 'traslado_registrado_hecho',
    format('Traslado ya hecho el %s (%s → %s, %s pallet%s%s), registrado después%s. Se autorizó, despachó y recibió en el mismo paso.',
           to_char(p_fecha, 'DD/MM/YYYY'), v_origen, v_destino, v_n, case when v_n = 1 then '' else 's' end,
           case when nullif(btrim(p_guia), '') is not null then ', guía ' || btrim(p_guia) else ', sin guía' end,
           case when v_archivo is not null then format(' desde la importación «%s»', v_archivo) else '' end),
    'info', jsonb_build_object('fecha_traslado', p_fecha, 'importacion_id', p_importacion_id));

  if v_pedidos is not null then
    perform registrar_evento('traslados', v_id, 'reservas_mudadas',
      format('Traslado ya hecho %s: los pallets apartados para %s viajaron con su reserva, que ahora está en %s.',
             v_numero, v_quien, v_destino),
      'info', jsonb_build_object('pedidos', to_jsonb(v_pedidos)));
  end if;

  /* ---- Las filas de la importación, marcadas en la misma operación ---- */
  if p_importacion_id is not null and p_filas is not null then
    update importaciones_excel_filas
       set estado = 'registrada', traslado_id = v_id, actualizado_en = now(),
           resultado = format('Registrado en el traslado %s (%s → %s), ya recibido en destino.', v_numero, v_origen, v_destino)
     where importacion_id = p_importacion_id and id = any(p_filas);
  end if;

  return query select v_id, v_numero;
end $function$;

revoke execute on function traslado_registrar_hecho(bigint, bigint, date, text, text, jsonb, bigint, bigint[]) from public, anon;
grant execute on function traslado_registrar_hecho(bigint, bigint, date, text, text, jsonb, bigint, bigint[]) to authenticated;
