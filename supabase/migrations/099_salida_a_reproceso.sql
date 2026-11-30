-- ============================================================================
--  099 · SALIDA A REPROCESO EN AJUSTES DE STOCK (Dany, 30/11)
-- ============================================================================
--  «Tengo salidas internas, de reproceso: ¿cómo sería?». El Kardex tenía el
--  movimiento salida_reproceso y el motivo «Salida a reproceso», pero ninguna
--  pantalla los registraba: registrarlo como merma o ajuste lo dejaba como
--  pérdida. Ahora stock_ajustar admite salida_reproceso (Gerencia, Operaciones
--  y Almacén, documento REP-xxxxxx), el motivo REPROCESO de salida queda para
--  ese movimiento y no pide autorización. Lo reprocesado vuelve como ingreso
--  con MOTIVO INGRESO «REPROCESO».
--
--  Solo cambia stock_ajustar (misma firma), el motivo y la regla de bultos.
--  Re-ejecutable.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.stock_ajustar(p_lote_id bigint, p_almacen_id bigint, p_tipo tipo_movimiento, p_bultos integer, p_peso_kg numeric, p_motivo_id bigint, p_detalle text, p_tocar_reservas boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s            int := signo_movimiento(p_tipo);
  m            motivos%rowtype;
  l            lotes%rowtype;
  e            existencias%rowtype;
  v_hay        boolean;
  v_almacen    text;
  v_b_antes    int;
  v_kg_antes   numeric(14,3);
  v_b_despues  int;
  v_kg_despues numeric(14,3);
  v_reservado  numeric(14,3) := 0;
  v_exceso     numeric(14,3) := 0;
  v_corte      numeric(14,3);
  v_pedidos    text;
  v_reducidas  jsonb := '[]'::jsonb;
  rv           record;
  v_id         bigint;
  v_doc        text;
  v_doc_tipo   text;
  v_costo      numeric(14,6);
  v_autoriza   uuid;
  v_nombre     text;
  v_texto      text;
begin
  /* ---- Quién ---- */
  if auth.uid() is null or not puede('gerencia','operaciones','almacen','calidad') then
    raise exception 'Su rol no puede registrar ajustes, mermas ni muestras.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_tipo not in ('ajuste_positivo','ajuste_negativo','salida_merma','salida_muestra','salida_reproceso') then
    raise exception 'Aquí solo se registran ajustes, mermas, muestras y salidas a reproceso. Los ingresos, traslados y despachos tienen su propia pantalla.';
  end if;

  if p_tipo in ('ajuste_positivo','ajuste_negativo') and not puede('gerencia','operaciones') then
    raise exception 'Los ajustes de stock los registra y autoriza Gerencia u Operaciones. Avíseles la diferencia que encontró.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_tipo = 'salida_merma' and not puede('gerencia','operaciones','almacen') then
    raise exception 'Las mermas las registran Gerencia, Operaciones o Almacén.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_tipo = 'salida_reproceso' and not puede('gerencia','operaciones','almacen') then
    raise exception 'Las salidas a reproceso las registran Gerencia, Operaciones o Almacén.'
      using errcode = 'insufficient_privilege';
  end if;

  v_nombre := case p_tipo
    when 'ajuste_positivo' then 'Ajuste que suma'
    when 'ajuste_negativo' then 'Ajuste que resta'
    when 'salida_merma'    then 'Merma'
    when 'salida_reproceso' then 'Salida a reproceso'
    else 'Muestra' end;

  /* ---- Cuánto ---- */
  if p_peso_kg is null or p_peso_kg <= 0 then
    raise exception 'Indique los kilos (más de cero). Si solo cambian los bultos, igual hay que decir cuánto pesan.';
  end if;
  if p_bultos is null or p_bultos < 0 then
    raise exception 'Los bultos no pueden ser negativos: el tipo de movimiento ya dice si suma o resta.';
  end if;

  /* ---- Por qué ---- */
  if p_detalle is null or length(trim(p_detalle)) < 10 then
    raise exception 'Explique qué pasó en al menos 10 caracteres: dentro de un mes nadie recordará por qué cambió el stock.';
  end if;

  select * into m from motivos where id = p_motivo_id and activo;
  if not found then
    raise exception 'Elija el motivo de la lista.';
  end if;
  if not (p_tipo = any(coalesce(
            m.tipos_movimiento,
            case when m.ambito = 'ajuste'
                 then array['ajuste_positivo','ajuste_negativo']::tipo_movimiento[]
                 else array[]::tipo_movimiento[] end))) then
    raise exception 'El motivo «%» no corresponde a un movimiento de tipo «%».', m.nombre, v_nombre;
  end if;
  if m.requiere_autorizacion and not puede('gerencia','operaciones') then
    raise exception 'El motivo «%» requiere autorización: lo registra Gerencia u Operaciones.', m.nombre
      using errcode = 'insufficient_privilege';
  end if;

  /* ---- Dónde ---- */
  select * into l from lotes where id = p_lote_id;
  if not found then raise exception 'Ese pallet no existe.'; end if;

  select nombre into v_almacen from almacenes where id = p_almacen_id and activo;
  if v_almacen is null then raise exception 'Elija una bodega activa.'; end if;

  select * into e from existencias where lote_id = p_lote_id and almacen_id = p_almacen_id for update;
  v_hay := found;
  v_b_antes  := coalesce(e.bultos, 0);
  v_kg_antes := coalesce(e.peso_neto_kg, 0);

  if s = -1 and (not v_hay or v_b_antes + v_kg_antes <= 0) then
    raise exception 'El pallet % no tiene stock en %: no hay nada que restar.', l.codigo_pallet, v_almacen;
  end if;

  v_b_despues  := v_b_antes + s * p_bultos;
  v_kg_despues := v_kg_antes + s * p_peso_kg;

  if v_b_despues < 0 or v_kg_despues < -0.001 then
    raise exception 'El pallet % quedaría en negativo: en % tiene % bultos · % kg y se quieren restar % bultos · % kg.',
      l.codigo_pallet, v_almacen, v_b_antes, texto_kg(v_kg_antes), p_bultos, texto_kg(p_peso_kg);
  end if;
  if v_b_despues = 0 and v_kg_despues > 0.001 then
    raise exception 'Quedarían % kg sin ningún bulto. Si sale el pallet entero, reste también todos sus kilos (%); si queda producto, deje al menos un bulto.',
      texto_kg(v_kg_despues), texto_kg(v_kg_antes);
  end if;
  if v_b_despues > 0 and v_kg_despues <= 0.001 then
    raise exception 'Quedarían % bultos sin peso. Reste también los bultos o deje algo de peso.', v_b_despues;
  end if;

  /* ---- Lo reservado ---- */
  if s = -1 then
    select coalesce(sum(peso_neto_kg), 0) into v_reservado
      from reservas
     where lote_id = p_lote_id and almacen_id = p_almacen_id
       and estado in ('activa','en_preparacion');

    v_exceso := v_reservado - greatest(v_kg_despues, 0);

    if v_exceso > 0.001 then
      select string_agg(distinct coalesce(p.numero_proforma, '(sin número)'), ', ')
        into v_pedidos
        from reservas r
        left join pedido_lineas pl on pl.id = r.pedido_linea_id
        left join pedidos p on p.id = pl.pedido_id
       where r.lote_id = p_lote_id and r.almacen_id = p_almacen_id
         and r.estado in ('activa','en_preparacion');

      if not p_tocar_reservas then
        raise exception 'Después de esto quedarían % kg en el pallet y hay % kg reservados para %. Si confirma, esas reservas se reducen en % kg y esos pedidos quedan con menos stock apartado.',
          texto_kg(v_kg_despues), texto_kg(v_reservado), v_pedidos, texto_kg(v_exceso)
          using hint = 'tocar_reservas';
      end if;
      if not puede('gerencia','operaciones') then
        raise exception 'Esto toca % kg reservados para %. Solo Gerencia u Operaciones pueden reducir reservas: pídales que lo registren.',
          texto_kg(v_exceso), v_pedidos
          using errcode = 'insufficient_privilege';
      end if;
    end if;
  end if;

  /* ---- El movimiento ----
     El número de documento sale del propio id del movimiento, que se pide
     antes de insertar: después ya no se puede tocar la fila (el Kardex no
     admite UPDATE). */
  v_costo := case when v_hay and coalesce(e.costo_promedio, 0) > 0 then e.costo_promedio
                  else coalesce(l.costo_unitario, 0) end;
  v_autoriza := case when m.requiere_autorizacion or p_tipo in ('ajuste_positivo','ajuste_negativo')
                     then auth.uid() end;
  v_id := nextval(pg_get_serial_sequence('movimientos', 'id'));
  v_doc_tipo := case p_tipo when 'salida_merma' then 'merma' when 'salida_muestra' then 'muestra'
                            when 'salida_reproceso' then 'reproceso' else 'ajuste' end;
  v_doc := case v_doc_tipo when 'merma' then 'MER' when 'muestra' then 'MUE' when 'reproceso' then 'REP' else 'AJU' end
           || '-' || lpad(v_id::text, 6, '0');

  insert into movimientos (id, tipo, lote_id, almacen_id, camara_id, bultos, peso_neto_kg,
                           costo_unitario, motivo_id, documento_tipo, documento_id, documento_ref,
                           usuario_id, autorizado_por, observaciones)
  values (v_id, p_tipo, p_lote_id, p_almacen_id, e.camara_id, p_bultos, p_peso_kg,
          v_costo, m.id, v_doc_tipo, v_id, v_doc,
          auth.uid(), v_autoriza, trim(p_detalle));

  /* ---- Las reservas que ya no tienen respaldo ---- */
  if v_exceso > 0.001 then
    for rv in
      select r.*, p.numero_proforma
        from reservas r
        left join pedido_lineas pl on pl.id = r.pedido_linea_id
        left join pedidos p on p.id = pl.pedido_id
       where r.lote_id = p_lote_id and r.almacen_id = p_almacen_id
         and r.estado in ('activa','en_preparacion')
       order by (r.estado = 'en_preparacion'), r.creado_en desc
       for update of r
    loop
      exit when v_exceso <= 0.001;
      v_corte := least(rv.peso_neto_kg, v_exceso);

      if rv.peso_neto_kg - v_corte <= 0.001 then
        update reservas
           set estado = 'liberada', liberado_por = auth.uid(), liberado_en = now(),
               motivo_liberacion = format('Liberada al registrar %s %s del pallet %s: ya no hay stock que la respalde.',
                                          lower(v_nombre), v_doc, l.codigo_pallet)
         where id = rv.id;
      else
        update reservas
           set peso_neto_kg = peso_neto_kg - v_corte,
               bultos = greatest(1, round(bultos * ((peso_neto_kg - v_corte) / peso_neto_kg))::int),
               observaciones = concat_ws(' · ', observaciones,
                 format('Reducida en %s kg por %s %s', texto_kg(v_corte), lower(v_nombre), v_doc))
         where id = rv.id;
      end if;

      perform registrar_evento('reservas', rv.id, 'reserva_reducida',
        format('Reserva de %s reducida en %s kg (de %s a %s kg) por %s %s del pallet %s.',
               coalesce(rv.numero_proforma, 'un pedido'), texto_kg(v_corte), texto_kg(rv.peso_neto_kg),
               texto_kg(rv.peso_neto_kg - v_corte), lower(v_nombre), v_doc, l.codigo_pallet),
        'advertencia',
        jsonb_build_object('lote_id', p_lote_id, 'movimiento_id', v_id, 'kg', v_corte));

      v_reducidas := v_reducidas || jsonb_build_object(
        'reserva_id', rv.id, 'pedido', rv.numero_proforma,
        'kg_antes', rv.peso_neto_kg, 'kg_despues', rv.peso_neto_kg - v_corte);
      v_exceso := v_exceso - v_corte;
    end loop;
  end if;

  /* ---- Historial del pallet, en cristiano ---- */
  v_texto := format('%s %s en %s: %s %s · %s kg (motivo: %s). %s Quedan %s · %s kg.',
    v_nombre, v_doc, v_almacen,
    case when s = 1 then 'suma' else 'resta' end,
    texto_bultos(p_bultos), texto_kg(p_peso_kg), m.nombre, trim(p_detalle),
    texto_bultos(v_b_despues), texto_kg(v_kg_despues));
  if jsonb_array_length(v_reducidas) > 0 then
    v_texto := v_texto || format(' Se redujeron %s reserva(s) que ya no tenían stock.', jsonb_array_length(v_reducidas));
  end if;

  perform registrar_evento('lotes', p_lote_id, 'stock_' || v_doc_tipo, v_texto,
    case when s = 1 then 'info' else 'advertencia' end::severidad_alerta,
    jsonb_build_object('movimiento_id', v_id, 'documento', v_doc, 'tipo', p_tipo,
                       'almacen_id', p_almacen_id, 'bultos', p_bultos, 'kg', p_peso_kg,
                       'motivo', m.nombre, 'reservas_reducidas', v_reducidas));

  return jsonb_build_object(
    'movimiento_id', v_id, 'documento', v_doc, 'tipo', p_tipo, 'pallet', l.codigo_pallet,
    'almacen', v_almacen, 'bultos_antes', v_b_antes, 'kg_antes', v_kg_antes,
    'bultos_despues', v_b_despues, 'kg_despues', v_kg_despues,
    'valor', round(p_peso_kg * v_costo, 2), 'reservas_reducidas', v_reducidas);
end;
$function$;

/* Una salida a reproceso puede ir sin bultos enteros (solo kilos), como la merma. */
alter table movimientos drop constraint if exists movimientos_bultos_validos;
alter table movimientos add constraint movimientos_bultos_validos check (
  bultos > 0 or (bultos = 0 and tipo = any (array['ajuste_positivo','ajuste_negativo','salida_merma','salida_muestra','salida_reproceso']::tipo_movimiento[]))
) not valid;

/* El motivo «Salida a reproceso» es de ese movimiento y no pide autorización. */
update motivos set tipos_movimiento = array['salida_reproceso']::tipo_movimiento[], requiere_autorizacion = false
 where codigo = 'REPROCESO' and ambito = 'salida';
