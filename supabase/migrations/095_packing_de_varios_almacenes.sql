-- ============================================================================
--  095 · UN CONTENEDOR CON PALLETS DE VARIOS ALMACENES (Dany, Almacén, 28/11)
-- ============================================================================
--  Dany: «al agregar los pallets, la lista que aparezca sea todo el stock de
--  la familia de todos los almacenes», con filtros por almacén y por cámara.
--
--  Hasta ahora un packing solo podía llevar pallets de la bodega del embarque,
--  y el despacho los descontaba todos de ahí. Pero un contenedor que sale de
--  Cámara 03 se completa con pallets de Cámara 01 o 02, o de Freeko. Por eso
--  cada pallet cargado guarda AHORA de qué almacén sale, y el despacho (y su
--  eliminación) descuenta y devuelve en ese almacén, no en el del embarque.
--
--  Lo ya cargado queda con el almacén del embarque: es de donde salía.
--  Re-ejecutable.
-- ============================================================================

alter table packing_lineas add column if not exists almacen_id bigint references almacenes(id);
comment on column packing_lineas.almacen_id is
  'De qué almacén sale este pallet (095). Vacío al insertar = el del embarque.';

update packing_lineas pl
   set almacen_id = e.almacen_id
  from packing_lists pk join embarques e on e.id = pk.embarque_id
 where pk.id = pl.packing_list_id and pl.almacen_id is null;

/* Quien no diga de dónde sale el pallet, sale de la bodega del embarque. */
create or replace function packing_lineas_almacen()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.almacen_id is null then
    select e.almacen_id into new.almacen_id
      from packing_lists pk join embarques e on e.id = pk.embarque_id
     where pk.id = new.packing_list_id;
  end if;
  return new;
end $$;

drop trigger if exists trg_packing_lineas_almacen on packing_lineas;
create trigger trg_packing_lineas_almacen
  before insert on packing_lineas
  for each row execute function packing_lineas_almacen();

alter table packing_lineas alter column almacen_id set not null;


/* ==========================================================================
   EL DESPACHO DESCUENTA CADA PALLET EN SU ALMACÉN
   --------------------------------------------------------------------------
   La misma función de la 075; solo cambia emb.almacen_id → ln.almacen_id en
   la existencia, el Kardex y las reservas. El despacho (la cabecera) sigue
   con el almacén del embarque.
   ========================================================================== */
create or replace function ejecutar_despacho(
  p_packing_list_id bigint,
  p_numero          text,
  p_ajustes         jsonb default null
) returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  pk  packing_lists%rowtype;
  emb embarques%rowtype;
  ln  record;
  r   record;
  aj  jsonb;
  ex  existencias%rowtype;
  v_despacho_id bigint;
  v_db int;  v_dk numeric(14,3);        -- lo que salió
  v_xb int;  v_xk numeric(14,3);        -- la diferencia
  v_motivo  text;
  v_detalle text;
  v_sale_dif boolean;                   -- ¿la diferencia sale del stock?
  v_sale_b  int;                        -- lo que sale del stock en total
  v_sale_kg numeric(14,3);
  v_bloqueo text;
  v_motivo_id bigint;
  v_nombre_dif text;
  v_costo numeric;
  v_queda  numeric;                     -- kilos por consumir
  v_suelta numeric;                     -- kilos de reserva por liberar
  v_aparte numeric;                     -- kilos que siguen apartados (no salieron)
  v_resto  numeric;
  v_rb     int;
  v_parte  numeric;
  v_bultos int;
  v_n      numeric;
  v_linea  text;
  v_no_salio jsonb := '{}'::jsonb;      -- pedido_linea_id → kg que no salieron
  v_diferencias text[] := '{}';
  v_cargado_kg numeric := 0;
  v_salio_kg   numeric := 0;
  k text;
begin
  /* ---- Quién ---- */
  if not puede('gerencia', 'operaciones', 'almacen', 'comex') then
    raise exception 'Despachan Gerencia, Operaciones, Almacén o Comercio Exterior: su usuario no puede sacar mercadería de cámara.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into pk from packing_lists where id = p_packing_list_id for update;
  if not found then raise exception 'Ese packing list ya no existe.'; end if;
  if pk.estado = 'cerrado' then raise exception 'El packing % ya fue despachado.', pk.codigo; end if;
  if pk.estado = 'anulado' then
    raise exception 'El packing % está anulado (su embarque se canceló): no se puede despachar.', pk.codigo;
  end if;

  select * into emb from embarques where id = pk.embarque_id;

  if not exists (select 1 from packing_lineas where packing_list_id = p_packing_list_id) then
    raise exception 'El packing % no tiene ni un pallet cargado.', pk.codigo;
  end if;
  if not exists (select 1 from plano_estiba where packing_list_id = p_packing_list_id) then
    raise exception 'No se puede despachar sin plano de estiba: sin él no se sabe qué pallet quedó en cada fila del contenedor.';
  end if;

  /* ---- Los ajustes tienen que ser de pallets de este contenedor, uno por pallet ---- */
  if p_ajustes is not null and jsonb_typeof(p_ajustes) <> 'array' then
    raise exception 'Lo que salió de cada pallet llegó mal armado. Recargue la pantalla y vuelva a intentarlo.';
  end if;
  if exists (
      select 1 from jsonb_array_elements(coalesce(p_ajustes, '[]'::jsonb)) x
       where not exists (select 1 from packing_lineas pl
                          where pl.packing_list_id = p_packing_list_id
                            and pl.lote_id::text = x->>'lote_id')) then
    raise exception 'Se indicó lo que salió de un pallet que no está en este contenedor. Recargue la pantalla.';
  end if;
  if (select count(*) from jsonb_array_elements(coalesce(p_ajustes, '[]'::jsonb)))
     <> (select count(distinct x->>'lote_id') from jsonb_array_elements(coalesce(p_ajustes, '[]'::jsonb)) x) then
    raise exception 'Un mismo pallet llegó dos veces en lo que salió. Recargue la pantalla.';
  end if;

  insert into despachos (packing_list_id, numero, almacen_id, encargado_id, creado_por)
  values (p_packing_list_id, p_numero, emb.almacen_id, pk.supervisor_id, auth.uid())
  returning id into v_despacho_id;

  for ln in
    select pl.*, l.codigo_pallet
      from packing_lineas pl join lotes l on l.id = pl.lote_id
     where pl.packing_list_id = p_packing_list_id
     order by pl.id
  loop
    /* ---- 1 · Lo que salió de este pallet ---- */
    select x into aj from jsonb_array_elements(coalesce(p_ajustes, '[]'::jsonb)) x
     where x->>'lote_id' = ln.lote_id::text limit 1;

    begin
      v_db := coalesce((aj->>'bultos')::int, ln.bultos);
      v_dk := round(coalesce((aj->>'kg')::numeric, ln.peso_neto_kg), 3);
    exception when others then
      raise exception 'Lo que salió del pallet % no es un número: revise los bultos y los kilos.', ln.codigo_pallet;
    end;

    if v_db < 0 or v_dk < 0 then
      raise exception 'Del pallet % no pueden salir cantidades negativas.', ln.codigo_pallet;
    end if;
    if v_db > ln.bultos then
      raise exception 'Del pallet % se cargaron % bultos: no pueden salir % (no se despacha más de lo cargado).',
        ln.codigo_pallet, ln.bultos, v_db;
    end if;
    if v_dk > ln.peso_neto_kg + 0.001 then
      raise exception 'Del pallet % se cargaron % kg: no pueden salir % kg (no se despacha más de lo cargado).',
        ln.codigo_pallet, texto_kg(ln.peso_neto_kg), texto_kg(v_dk);
    end if;
    if (v_db = 0) <> (v_dk <= 0.0005) then
      raise exception 'Del pallet % salen % bultos y % kg: si salen bultos tienen que salir kilos, y al revés.',
        ln.codigo_pallet, v_db, texto_kg(v_dk);
    end if;

    v_xb := ln.bultos - v_db;
    v_xk := round(ln.peso_neto_kg - v_dk, 3);
    if v_xk < 0 then v_xk := 0; end if;
    v_motivo := null; v_detalle := null; v_sale_dif := false;

    if v_xb > 0 or v_xk > 0.0005 then
      v_motivo  := nullif(btrim(coalesce(aj->>'motivo', '')), '');
      v_detalle := nullif(btrim(coalesce(aj->>'detalle', '')), '');
      if v_motivo is null or v_motivo not in ('muestreo', 'merma', 'no_entro', 'otro') then
        raise exception 'Del pallet % salen % de % bultos: diga el motivo de la diferencia (muestreo, sacos dañados, no entró u otro).',
          ln.codigo_pallet, v_db, ln.bultos;
      end if;
      if v_motivo = 'otro' and length(coalesce(v_detalle, '')) < 5 then
        raise exception 'Del pallet % salió distinto de lo cargado por «otro» motivo: escriba qué pasó (al menos 5 letras).', ln.codigo_pallet;
      end if;
      if v_xb > 0 and v_xk <= 0.0005 then
        raise exception 'Del pallet % salen % bultos menos pero los mismos kilos: corrija los kilos que salieron.', ln.codigo_pallet, v_xb;
      end if;
      if v_motivo in ('no_entro', 'otro') and v_xb = 0 then
        raise exception 'Lo que no sale del pallet % vuelve a cámara en sacos enteros: indique cuántos bultos no salieron.', ln.codigo_pallet;
      end if;
      v_sale_dif := v_motivo in ('muestreo', 'merma');
    end if;

    /* ---- 2 · Un pallet bloqueado por Calidad no sale ----
       Solo puede quedarse en cámara: «no entró» u «otro» por el pallet entero. */
    v_bloqueo := lote_bloqueo_texto(ln.lote_id);
    if v_bloqueo is not null and (v_db > 0 or v_sale_dif) then
      raise exception 'El pallet % está bloqueado por Calidad (%) y no puede salir. Quítelo del contenedor o espere a que Calidad lo libere.',
        ln.codigo_pallet, v_bloqueo
        using hint = 'bloqueado_calidad';
    end if;

    /* ---- 3 · Tiene que estar en la bodega ---- */
    select * into ex from existencias
     where lote_id = ln.lote_id and almacen_id = ln.almacen_id for update;
    v_sale_b  := v_db + (case when v_sale_dif then v_xb else 0 end);
    v_sale_kg := v_dk + (case when v_sale_dif then v_xk else 0 end);
    if v_sale_b > 0 or v_sale_kg > 0.0005 then
      if not found or ex.bultos < v_sale_b or ex.peso_neto_kg < v_sale_kg - 0.001 then
        raise exception 'El pallet % ya no tiene en la bodega lo que se cargó: hay % bultos · % kg y saldrían % bultos · % kg. Revise el contenedor.',
          ln.codigo_pallet, coalesce(ex.bultos, 0), texto_kg(coalesce(ex.peso_neto_kg, 0)),
          v_sale_b, texto_kg(v_sale_kg);
      end if;
    end if;
    v_costo := coalesce(ex.costo_promedio, 0);

    /* ---- 4 · El Kardex: lo que salió al cliente ---- */
    if v_db > 0 then
      insert into movimientos (tipo, lote_id, almacen_id, bultos, peso_neto_kg, costo_unitario,
                               documento_tipo, documento_id, documento_ref, usuario_id, observaciones)
      values ('salida_despacho', ln.lote_id, ln.almacen_id, v_db, v_dk, v_costo,
              'despacho', v_despacho_id, p_numero, auth.uid(),
              case when v_motivo is not null then
                format('Cargados %s · %s kg; salieron %s · %s kg.', texto_bultos(ln.bultos), texto_kg(ln.peso_neto_kg),
                       texto_bultos(v_db), texto_kg(v_dk)) end);
    end if;

    /* ---- 5 · El Kardex: la muestra o la merma, cada una con su movimiento ---- */
    if v_sale_dif then
      select id, nombre into v_motivo_id, v_nombre_dif from motivos
       where ambito = 'salida' and codigo = case v_motivo when 'muestreo' then 'M_DESPACHO' else 'MERMA_DESPACHO' end;
      insert into movimientos (tipo, lote_id, almacen_id, bultos, peso_neto_kg, costo_unitario, motivo_id,
                               documento_tipo, documento_id, documento_ref, usuario_id, autorizado_por, observaciones)
      values (case v_motivo when 'muestreo' then 'salida_muestra' else 'salida_merma' end::tipo_movimiento,
              ln.lote_id, ln.almacen_id, v_xb, v_xk, v_costo, v_motivo_id,
              'despacho', v_despacho_id, p_numero, auth.uid(),
              case when puede('gerencia', 'operaciones') then auth.uid() end,
              format('%s en el despacho %s (packing %s)%s', coalesce(v_nombre_dif, 'Salida'), p_numero, pk.codigo,
                     coalesce(': ' || v_detalle, '.')));
    end if;

    /* ---- 6 · Las reservas ----
       En el mismo orden de siempre (066): primero la de la línea del pedido a
       la que va el pallet, luego las de los pedidos de este embarque.
         a) se consume lo que salió;
         b) si la diferencia salió del stock (muestra, merma), se libera esa
            parte de la reserva: ya no hay mercadería que la respalde;
         c) si no salió del stock (no entró, otro), la reserva sigue apartada.
       En b) y c) se anota a qué línea del pedido le faltó: eso es lo que el
       embarque deja de dar por programado. */
    v_queda  := v_dk;
    v_suelta := case when v_sale_dif then v_xk else 0 end;
    v_aparte := case when v_motivo in ('no_entro', 'otro') then v_xk else 0 end;
    for r in
      select rv.*
        from reservas rv
        join pedido_lineas pl on pl.id = rv.pedido_linea_id
       where rv.lote_id = ln.lote_id
         and rv.almacen_id = ln.almacen_id
         and rv.estado in ('activa', 'en_preparacion')
         and (rv.pedido_linea_id = ln.pedido_linea_id
              or pl.pedido_id in (select pedido_id from embarque_pedidos where embarque_id = pk.embarque_id))
       order by (rv.pedido_linea_id = ln.pedido_linea_id) desc nulls last, rv.id
       for update of rv
    loop
      exit when v_queda <= 0.0005 and v_suelta <= 0.0005 and v_aparte <= 0.0005;
      v_resto := r.peso_neto_kg;
      v_rb    := r.bultos;

      -- a) Lo que salió: consumida.
      if v_queda > 0.0005 then
        if v_resto <= v_queda + 0.0005 then
          update reservas set estado = 'consumida' where id = r.id;
          v_queda := v_queda - v_resto;
          continue;
        end if;
        v_parte  := v_queda;
        v_bultos := greatest(1, round(v_rb * v_parte / v_resto)::int);
        v_resto  := v_resto - v_parte;
        v_rb     := greatest(1, v_rb - v_bultos);
        update reservas set peso_neto_kg = v_resto, bultos = v_rb where id = r.id;
        insert into reservas (pedido_linea_id, lote_id, almacen_id, bultos, peso_neto_kg, estado,
                              vence_el, creado_por, observaciones)
        values (r.pedido_linea_id, r.lote_id, r.almacen_id, v_bultos, v_parte, 'consumida',
                r.vence_el, auth.uid(), format('Parte despachada en %s', p_numero));
        v_queda := 0;
      end if;

      -- b) Lo que salió como muestra o merma: liberada.
      if v_suelta > 0.0005 then
        v_n := least(v_resto, v_suelta);
        if v_resto - v_n <= 0.0005 then
          update reservas
             set estado = 'liberada', liberado_por = auth.uid(), liberado_en = now(),
                 motivo_liberacion = format('Salió como %s al despachar %s (pallet %s).',
                   case v_motivo when 'muestreo' then 'muestra' else 'merma' end, p_numero, ln.codigo_pallet)
           where id = r.id;
        else
          v_bultos := greatest(1, round(v_rb * v_n / v_resto)::int);
          update reservas set peso_neto_kg = v_resto - v_n, bultos = greatest(1, v_rb - v_bultos) where id = r.id;
          insert into reservas (pedido_linea_id, lote_id, almacen_id, bultos, peso_neto_kg, estado, vence_el,
                                creado_por, liberado_por, liberado_en, motivo_liberacion, observaciones)
          values (r.pedido_linea_id, r.lote_id, r.almacen_id, v_bultos, v_n, 'liberada', r.vence_el,
                  auth.uid(), auth.uid(), now(),
                  format('Salió como %s al despachar %s (pallet %s).',
                    case v_motivo when 'muestreo' then 'muestra' else 'merma' end, p_numero, ln.codigo_pallet),
                  format('Parte que no llegó al cliente en %s', p_numero));
        end if;
        v_linea := r.pedido_linea_id::text;
        v_no_salio := jsonb_set(v_no_salio, array[v_linea], to_jsonb(coalesce((v_no_salio->>v_linea)::numeric, 0) + v_n));
        v_suelta := v_suelta - v_n;

      -- c) Lo que no salió y vuelve a cámara: sigue apartado para su pedido.
      elsif v_aparte > 0.0005 then
        v_n := least(v_resto, v_aparte);
        update reservas
           set observaciones = concat_ws(' · ', observaciones,
                 format('%s kg no salieron en %s: siguen apartados', texto_kg(v_n), p_numero))
         where id = r.id;
        v_linea := r.pedido_linea_id::text;
        v_no_salio := jsonb_set(v_no_salio, array[v_linea], to_jsonb(coalesce((v_no_salio->>v_linea)::numeric, 0) + v_n));
        v_aparte := v_aparte - v_n;
      end if;
    end loop;

    /* ---- 7 · El packing guarda lo cargado y pasa a decir lo que salió ---- */
    if v_motivo is not null then
      update packing_lineas
         set bultos_cargados = ln.bultos, kg_cargados = ln.peso_neto_kg,
             bultos = v_db, peso_neto_kg = v_dk,
             motivo_diferencia = v_motivo, detalle_diferencia = v_detalle
       where id = ln.id;
      v_diferencias := v_diferencias || format('%s: salieron %s de %s (%s · %s kg menos)%s',
        ln.codigo_pallet, v_db, texto_bultos(ln.bultos),
        case v_motivo when 'muestreo' then 'muestreo' when 'merma' then 'sacos dañados'
                      when 'no_entro' then 'no entró en el contenedor' else 'otro motivo' end,
        texto_kg(v_xk), coalesce(': ' || v_detalle, ''));
    end if;
    v_cargado_kg := v_cargado_kg + ln.peso_neto_kg;
    v_salio_kg   := v_salio_kg + v_dk;
  end loop;

  /* ---- 8 · Lo que no salió deja de estar «programado» en este embarque ---- */
  for k in select jsonb_object_keys(v_no_salio) loop
    update embarque_lineas el
       set kg_no_despachado = least(el.cantidad_kg, el.kg_no_despachado + (v_no_salio->>k)::numeric)
     where el.id = (select id from embarque_lineas
                     where embarque_id = pk.embarque_id and pedido_linea_id = k::bigint
                     order by cantidad_kg - kg_no_despachado desc, id limit 1);
  end loop;

  update packing_lists set estado = 'cerrado' where id = p_packing_list_id;
  -- El embarque, despachado solo si ya no le queda ningún contenedor abierto.
  update embarques set estado = case
           when exists (select 1 from packing_lists
                         where embarque_id = pk.embarque_id and id <> p_packing_list_id
                           and estado in ('abierto', 'en_carga'))
           then 'en_preparacion'::estado_embarque else 'despachado'::estado_embarque end
   where id = pk.embarque_id;

  /* ---- 9 · El historial: en el despacho y en el packing ---- */
  perform registrar_evento('despachos', v_despacho_id, 'despacho_ejecutado',
    format('Despacho %s ejecutado desde el packing %s: salieron %s kg%s',
           p_numero, pk.codigo, texto_kg(v_salio_kg),
           case when cardinality(v_diferencias) > 0
                then format(' de %s kg cargados. Diferencias: %s.', texto_kg(v_cargado_kg), array_to_string(v_diferencias, ' · '))
                else '.' end),
    case when cardinality(v_diferencias) > 0 then 'advertencia' else 'info' end::severidad_alerta,
    jsonb_build_object('packing_list_id', p_packing_list_id, 'cargado_kg', v_cargado_kg, 'salio_kg', v_salio_kg));
  perform registrar_evento('packing_lists', p_packing_list_id, 'despacho_ejecutado',
    format('Despachado en %s%s', p_numero,
           case when cardinality(v_diferencias) > 0
                then '. Salió distinto de lo cargado: ' || array_to_string(v_diferencias, ' · ') || '.'
                else ': salió todo lo cargado.' end),
    case when cardinality(v_diferencias) > 0 then 'advertencia' else 'info' end::severidad_alerta,
    jsonb_build_object('despacho_id', v_despacho_id));

  return v_despacho_id;
end;
$$;
comment on function ejecutar_despacho(bigint, text, jsonb) is
  'Despacha un packing: Kardex, reservas, packing cerrado y embarque. Con p_ajustes, lo que salió de verdad por pallet y el motivo de la diferencia (075). Cada pallet sale de su almacén (095).';
revoke execute on function ejecutar_despacho(bigint, text, jsonb) from public, anon;
grant execute on function ejecutar_despacho(bigint, text, jsonb) to authenticated;


/* ==========================================================================
   ELIMINAR UN DESPACHO DEVUELVE LAS RESERVAS EN EL ALMACÉN DE CADA PALLET
   --------------------------------------------------------------------------
   La misma función de la 089 (el Kardex ya volvía con el almacén de cada
   movimiento); solo cambia d.almacen_id → ln.almacen_id en las reservas.
   ========================================================================== */
create or replace function eliminar_despacho(p_despacho_id bigint, p_motivo text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  d         despachos%rowtype;
  pk        packing_lists%rowtype;
  emb       embarques%rowtype;
  m         record;
  ln        record;
  r         record;
  v_motivo  text := btrim(coalesce(p_motivo, ''));
  v_nombre  text;
  v_doc     text;
  v_fact    text;
  v_queda   numeric;
  v_kg      numeric := 0;
  v_bultos  int := 0;
  v_pallets int := 0;
  v_detalle jsonb := '[]'::jsonb;
  v_proformas text;
  v_archivos int;
begin
  /* ---- Quién y por qué ---- */
  if auth.uid() is null or not puede('gerencia') then
    raise exception 'Eliminar un despacho lo hace solo Gerencia.'
      using errcode = 'insufficient_privilege';
  end if;
  if length(v_motivo) < 5 then
    raise exception 'Explique por qué se elimina el despacho (al menos 5 caracteres): queda en el historial de despachos eliminados.';
  end if;

  select * into d from despachos where id = p_despacho_id for update;
  if not found then raise exception 'Ese despacho ya no existe.'; end if;

  select string_agg(numero, ', ') into v_fact
    from facturas where despacho_id = d.id and estado <> 'anulada';
  if v_fact is not null then
    raise exception 'El despacho % tiene el comprobante % vigente. Anúlelo primero en Finanzas y después elimine el despacho.',
      d.numero, v_fact;
  end if;

  select * into pk  from packing_lists where id = d.packing_list_id for update;
  select * into emb from embarques where id = pk.embarque_id for update;
  select nombre into v_nombre from usuarios where id = auth.uid();
  v_doc := 'ANUL-' || d.numero;

  /* ---- Lo que salía, para el historial ---- */
  select string_agg(distinct coalesce(p.numero_proforma, '(sin número)'), ', ') into v_proformas
    from packing_lineas pl
    join pedido_lineas pli on pli.id = pl.pedido_linea_id
    join pedidos p on p.id = pli.pedido_id
   where pl.packing_list_id = pk.id;

  /* ---- 1 · El Kardex: cada salida vuelve a cámara ---- */
  for m in
    select * from movimientos
     where documento_tipo = 'despacho' and documento_id = d.id
       and signo_movimiento(tipo) = -1
     order by id
  loop
    insert into movimientos (tipo, lote_id, almacen_id, camara_id, bultos, peso_neto_kg, costo_unitario,
                             documento_tipo, documento_id, documento_ref, usuario_id, observaciones)
    values ('anulacion_despacho', m.lote_id, m.almacen_id, m.camara_id, m.bultos, m.peso_neto_kg, m.costo_unitario,
            'anulacion_despacho', d.id, v_doc, auth.uid(),
            format('Vuelve a cámara: %s eliminó el despacho %s (%s). Motivo: %s',
                   coalesce(v_nombre, 'Gerencia'), d.numero, lower(etiqueta_estado(m.tipo::text)), v_motivo));
  end loop;

  /* ---- 2 · Las reservas consumidas vuelven a estar apartadas ----
     Las mismas que consumió ejecutar_despacho, en el mismo orden: primero la
     de la línea del pedido del pallet, luego las de los pedidos del embarque;
     las más recientes primero. Lo que salió como muestra o merma no se vuelve
     a apartar: regresa como stock libre. */
  for ln in
    select pl.*, l.codigo_pallet
      from packing_lineas pl join lotes l on l.id = pl.lote_id
     where pl.packing_list_id = pk.id
     order by pl.id
  loop
    v_pallets := v_pallets + 1;
    v_bultos  := v_bultos + ln.bultos;
    v_kg      := v_kg + ln.peso_neto_kg;
    v_detalle := v_detalle || jsonb_build_object(
      'lote_id', ln.lote_id, 'pallet', ln.codigo_pallet, 'bultos', ln.bultos, 'kg', ln.peso_neto_kg,
      'bultos_cargados', ln.bultos_cargados, 'kg_cargados', ln.kg_cargados, 'motivo', ln.motivo_diferencia);

    v_queda := ln.peso_neto_kg;
    for r in
      select rv.*
        from reservas rv
        join pedido_lineas pli on pli.id = rv.pedido_linea_id
       where rv.lote_id = ln.lote_id
         and rv.almacen_id = ln.almacen_id
         and rv.estado = 'consumida'
         and (rv.pedido_linea_id = ln.pedido_linea_id
              or pli.pedido_id in (select pedido_id from embarque_pedidos where embarque_id = pk.embarque_id))
       order by (rv.pedido_linea_id = ln.pedido_linea_id) desc nulls last, rv.id desc
       for update of rv
    loop
      exit when v_queda <= 0.0005;
      update reservas
         set estado = 'activa',
             vence_el = case when vence_el is not null and vence_el < now() + interval '3 days'
                             then now() + interval '7 days' else vence_el end,
             observaciones = concat_ws(' · ', observaciones, format('Vuelve a apartarse: se eliminó el despacho %s', d.numero))
       where id = r.id;
      v_queda := v_queda - r.peso_neto_kg;
    end loop;

    /* Lo que no salió deja de restar en el embarque (075). */
    if ln.motivo_diferencia is not null and ln.pedido_linea_id is not null then
      update embarque_lineas el
         set kg_no_despachado = greatest(0, el.kg_no_despachado - (ln.kg_cargados - ln.peso_neto_kg))
       where el.id = (select id from embarque_lineas
                       where embarque_id = pk.embarque_id and pedido_linea_id = ln.pedido_linea_id
                       order by kg_no_despachado desc, id limit 1);
    end if;
  end loop;

  /* ---- 3 · El packing y el embarque vuelven a antes de despachar ----
     Primero el packing deja de estar cerrado: un packing cerrado no deja
     tocar sus líneas (075). */
  update packing_lists set estado = 'en_carga' where id = pk.id;
  update packing_lineas
     set bultos = bultos_cargados, peso_neto_kg = kg_cargados,
         bultos_cargados = null, kg_cargados = null,
         motivo_diferencia = null, detalle_diferencia = null
   where packing_list_id = pk.id and bultos_cargados is not null;
  update embarques set estado = 'en_preparacion' where id = emb.id and estado = 'despachado';

  /* ---- 4 · El historial ---- */
  select count(*) into v_archivos from despacho_archivos where despacho_id = d.id;
  insert into despachos_eliminados (despacho_id, numero, packing_list_id, packing, embarque_id, embarque, almacen,
                                    fecha_salida, pallets, bultos, kg, proformas, detalle, motivo,
                                    eliminado_por, eliminado_por_nombre)
  values (d.id, d.numero, pk.id, pk.codigo, emb.id, emb.numero,
          (select nombre from almacenes where id = d.almacen_id),
          d.fecha_salida, v_pallets, v_bultos, v_kg, v_proformas,
          v_detalle || case when v_archivos > 0
                            then jsonb_build_array(jsonb_build_object('archivos_adjuntos', v_archivos))
                            else '[]'::jsonb end,
          v_motivo, auth.uid(), v_nombre);

  perform registrar_evento('packing_lists', pk.id, 'despacho_eliminado',
    format('%s eliminó el despacho %s: el packing vuelve a «en carga» y lo que salió (%s kg) volvió a cámara. Motivo: %s',
           coalesce(v_nombre, 'Gerencia'), d.numero, texto_kg(v_kg), v_motivo),
    'advertencia', jsonb_build_object('despacho', d.numero, 'motivo', v_motivo));
  if emb.id is not null then
    perform registrar_evento('embarques', emb.id, 'despacho_eliminado',
      format('%s eliminó el despacho %s (packing %s). Motivo: %s', coalesce(v_nombre, 'Gerencia'), d.numero, pk.codigo, v_motivo),
      'advertencia', jsonb_build_object('despacho', d.numero, 'motivo', v_motivo));
  end if;

  /* ---- 5 · Fuera el despacho ---- */
  delete from alertas where entidad = 'despachos' and entidad_id = d.id;
  delete from despacho_archivos where despacho_id = d.id;
  update facturas set despacho_id = null where despacho_id = d.id;   -- solo anuladas, por la regla de arriba
  delete from despachos where id = d.id;

  return format('Despacho %s eliminado. Volvieron a cámara %s · %s kg (%s), las reservas volvieron a apartarse y el packing %s quedó en carga para corregirlo o volver a despacharlo.',
                d.numero, texto_bultos(v_bultos), texto_kg(v_kg), v_doc, pk.codigo);
end;
$$;
comment on function eliminar_despacho(bigint, text) is
  'Elimina un despacho (089): devuelve lo que salió con movimientos inversos, reactiva las reservas, reabre el packing y lo anota en despachos_eliminados. Solo Gerencia.';
revoke execute on function eliminar_despacho(bigint, text) from public, anon;
grant  execute on function eliminar_despacho(bigint, text) to authenticated;
