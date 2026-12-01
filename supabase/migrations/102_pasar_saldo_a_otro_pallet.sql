-- ============================================================================
--  102 · PASAR EL SALDO DE UN PALLET A OTRO PALLET QUE INGRESA (Dany, 01/12)
-- ----------------------------------------------------------------------------
--  «Saldos que quedan de stock de pallets que han sido tomados para embarque,
--  poderlos agregar a otro pallet nuevo ingresante.»
--
--  Del pallet A salieron sacos a un contenedor y le quedó un saldo (10 sacos).
--  En cámara, Dany pone esos 10 sacos encima del pallet B que acaba de entrar.
--  Para el ERP pasan a ser una PARTE de B, igual que un pallet armado en varias
--  fechas (src/lib/palletPartes.ts, 28/11):
--    · nace un pallet hijo de A con el número de B y el prefijo y el día de A:
--        A = NU J06 26 30949, B = FL J24 26 33284  →  NU J06 26 33284
--      así conserva la fecha de producción, el lote, el costo y la
--      trazabilidad de A, y packing, traslados, ajustes y la conciliación lo
--      juntan con B por su número;
--    · si esa parte ya existe (otro saldo del mismo día ya pasó a B), se suma;
--    · si B está en otra cámara de la planta, los sacos pasan a la de B.
--  Kardex: salida por división de A y entrada por división a la parte de B,
--  con el mismo documento PAS-xxxxxx. Lo apartado viaja con los sacos.
-- ============================================================================
create or replace function public.pallet_pasar_saldo(
  p_lote_id bigint,
  p_almacen_id bigint,
  p_bultos integer,
  p_peso_kg numeric,
  p_lote_destino bigint,
  p_detalle text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  l           lotes%rowtype;      -- A: el pallet del saldo
  b           lotes%rowtype;      -- B: el pallet al que se suma
  t           lotes%rowtype;      -- la parte de B que recibe los sacos
  e           existencias%rowtype;
  eb          existencias%rowtype;
  v_almacen   text;
  v_almacen_b text;
  v_dest      bigint;
  ra          text[];
  rb          text[];
  v_codigo    text;
  v_nuevo     boolean := false;
  v_reservado numeric(14,3);
  v_libre     numeric(14,3);
  v_mover     numeric(14,3);
  v_n         numeric(14,3);
  v_b         int;
  v_donde     text;
  v_mov_id    bigint;
  v_doc       text;
  v_costo     numeric(14,6);
  v_detalle   text := nullif(btrim(coalesce(p_detalle, '')), '');
  v_peso      numeric(14,3) := p_peso_kg;
  rv          record;
begin
  /* ---- Quién ---- */
  if auth.uid() is null or not puede('gerencia','operaciones','almacen') then
    raise exception 'Su rol no puede pasar saldos entre pallets: lo hacen Almacén, Operaciones o Gerencia.'
      using errcode = 'insufficient_privilege';
  end if;

  /* ---- Los dos pallets ---- */
  select * into l from lotes where id = p_lote_id;
  if not found then raise exception 'El pallet del saldo no existe.'; end if;
  select * into b from lotes where id = p_lote_destino;
  if not found then raise exception 'El pallet al que se suma no existe.'; end if;
  if b.id = l.id then raise exception 'Elija otro pallet: el saldo no se puede pasar al mismo pallet.'; end if;
  if b.sku_presentacion_id <> l.sku_presentacion_id then
    raise exception 'El pallet % es de otro producto o presentación: el saldo de % solo se suma a un pallet del mismo SKU y presentación.',
      b.codigo_pallet, l.codigo_pallet;
  end if;

  ra := regexp_match(upper(btrim(regexp_replace(l.codigo_pallet, '\s+', ' ', 'g'))), '^([A-Z]+) ([A-Z]{1,2}\d{1,2}) (\d{2}) (\d{4,6})$');
  rb := regexp_match(upper(btrim(regexp_replace(b.codigo_pallet, '\s+', ' ', 'g'))), '^([A-Z]+) ([A-Z]{1,2}\d{1,2}) (\d{2}) (\d{4,6})$');
  if ra is null or rb is null then
    raise exception 'Los códigos tienen que tener la forma «NU J06 26 30949» para juntar el saldo por número de pallet (% · %). Use «Dividir pallet» con el número que corresponda.',
      l.codigo_pallet, b.codigo_pallet;
  end if;
  if ra[3] = rb[3] and ra[4] = rb[4] then
    raise exception 'El saldo de % ya es parte del pallet % (mismo número).', l.codigo_pallet, rb[4];
  end if;

  /* ---- Dónde está cada uno ---- */
  select nombre into v_almacen from almacenes where id = p_almacen_id and activo;
  if v_almacen is null then raise exception 'Elija una bodega activa.'; end if;
  select * into e from existencias where lote_id = p_lote_id and almacen_id = p_almacen_id for update;
  if not found or e.bultos <= 0 then
    raise exception 'El pallet % no tiene stock en %.', l.codigo_pallet, v_almacen;
  end if;

  --  B: en la misma bodega si está ahí; si no, donde tenga más sacos.
  select * into eb from existencias
   where lote_id = b.id and bultos > 0
   order by (almacen_id = p_almacen_id) desc, bultos desc
   limit 1;
  if not found then
    raise exception 'El pallet % no tiene stock en ninguna bodega: el saldo se suma a un pallet que está en cámara.', b.codigo_pallet;
  end if;
  v_dest := eb.almacen_id;
  select nombre into v_almacen_b from almacenes where id = v_dest;
  if v_dest <> p_almacen_id and not (
       exists (select 1 from camaras c where c.almacen_id = p_almacen_id)
   and exists (select 1 from camaras c where c.almacen_id = v_dest)) then
    raise exception 'El saldo está en % y el pallet % en %: son bodegas distintas. Primero traslade el saldo.',
      v_almacen, b.codigo_pallet, v_almacen_b;
  end if;

  /* ---- Cuánto ---- */
  if p_bultos is null or p_bultos <= 0 then
    raise exception 'Indique cuántos bultos pasan (más de cero).';
  end if;
  if v_peso is null or v_peso <= 0 then
    raise exception 'Indique cuántos kilos pasan (más de cero).';
  end if;
  if p_bultos > e.bultos or v_peso > e.peso_neto_kg + 0.001 then
    raise exception 'El pallet % tiene % · % kg en %: no pueden pasar más.',
      l.codigo_pallet, texto_bultos(e.bultos), texto_kg(e.peso_neto_kg), v_almacen;
  end if;
  if p_bultos = e.bultos then
    v_peso := e.peso_neto_kg;                       -- pasa todo el saldo: también todos sus kilos
  elsif v_peso >= e.peso_neto_kg - 0.001 then
    raise exception 'Quedarían % sin kilos en %: si pasa todo el peso, pasan también todos los bultos.',
      texto_bultos(e.bultos - p_bultos), l.codigo_pallet;
  end if;

  /* ---- Lo que no se puede tocar ---- */
  if lote_bloqueado(l.id) then
    raise exception 'El pallet % está observado o inmovilizado por Calidad: su saldo no se mezcla con otro pallet hasta que Calidad lo libere.', l.codigo_pallet;
  end if;
  if lote_bloqueado(b.id) then
    raise exception 'El pallet % está observado o inmovilizado por Calidad: no se le suman sacos hasta que Calidad lo libere.', b.codigo_pallet;
  end if;
  select string_agg(distinct pk.codigo, ', ') into v_donde
    from packing_lineas pl join packing_lists pk on pk.id = pl.packing_list_id
   where pl.lote_id in (l.id, b.id) and pk.estado in ('abierto','en_carga');
  if v_donde is not null then
    raise exception 'Uno de los dos pallets está cargado en el packing %. Quítelo del packing antes de juntar el saldo.', v_donde;
  end if;
  select string_agg(distinct tr.numero, ', ') into v_donde
    from traslado_lineas tl join traslados tr on tr.id = tl.traslado_id
   where tl.lote_id in (l.id, b.id) and tr.estado in ('borrador','autorizado','en_transito');
  if v_donde is not null then
    raise exception 'Uno de los dos pallets está en el traslado %, que no ha terminado. Junte el saldo cuando se cierre o se anule.', v_donde;
  end if;

  /* ---- La parte de B que recibe los sacos ---- */
  v_codigo := ra[1] || ' ' || ra[2] || ' ' || rb[3] || ' ' || rb[4];
  select * into t from lotes x
   where upper(btrim(regexp_replace(x.codigo_pallet, '\s+', ' ', 'g'))) = v_codigo
   order by id limit 1;
  if found then
    --  Otro saldo del mismo día ya pasó a B: se suma a esa parte.
    if t.sku_presentacion_id <> l.sku_presentacion_id or t.fecha_produccion <> l.fecha_produccion then
      raise exception 'Ya existe un pallet % de otro producto o de otra fecha: el saldo no se puede juntar con ese número.', v_codigo;
    end if;
    if lote_bloqueado(t.id) then
      raise exception 'El pallet % está observado o inmovilizado por Calidad.', v_codigo;
    end if;
  end if;

  v_costo := case when coalesce(e.costo_promedio, 0) > 0 then e.costo_promedio else l.costo_unitario end;
  if t.id is null then
    v_nuevo := true;
    perform set_config('app.costos_carga_historica', 'si', true);
    insert into lotes (codigo_pallet, codigo_lote, campania, sku_presentacion_id, fecha_produccion, juliano,
                       planta_id, linea_procesadora_id, turno, proceso, bultos_iniciales, peso_neto_inicial_kg,
                       costo_unitario, costo_origen, costo_vigencia_id, observaciones, creado_por, lote_origen_id)
    values (v_codigo, l.codigo_lote, l.campania, l.sku_presentacion_id, l.fecha_produccion, l.juliano,
            l.planta_id, l.linea_procesadora_id, l.turno, l.proceso, p_bultos, v_peso,
            v_costo, l.costo_origen, l.costo_vigencia_id,
            concat_ws(' · ', format('Saldo del pallet %s que pasó al pallet %s', l.codigo_pallet, b.codigo_pallet), v_detalle),
            auth.uid(), l.id)
    returning * into t;
    perform set_config('app.costos_carga_historica', '', true);
  else
    update lotes
       set bultos_iniciales = bultos_iniciales + p_bultos,
           peso_neto_inicial_kg = peso_neto_inicial_kg + v_peso
     where id = t.id;
  end if;

  /* ---- Kardex: sale de A y entra a la parte de B, con el mismo documento ---- */
  v_mov_id := nextval(pg_get_serial_sequence('movimientos', 'id'));
  v_doc := 'PAS-' || lpad(v_mov_id::text, 6, '0');
  insert into movimientos (id, tipo, lote_id, almacen_id, camara_id, bultos, peso_neto_kg, costo_unitario,
                           documento_tipo, documento_id, documento_ref, usuario_id, observaciones)
  values (v_mov_id, 'division_salida', l.id, p_almacen_id, e.camara_id, p_bultos, v_peso, v_costo,
          'pasar_saldo', v_mov_id, v_doc, auth.uid(),
          concat_ws(' · ', format('El saldo pasa al pallet %s (como %s)', b.codigo_pallet, v_codigo), v_detalle));
  insert into movimientos (tipo, lote_id, almacen_id, camara_id, bultos, peso_neto_kg, costo_unitario,
                           documento_tipo, documento_id, documento_ref, usuario_id, observaciones)
  values ('division_ingreso', t.id, v_dest, eb.camara_id, p_bultos, v_peso, v_costo,
          'pasar_saldo', v_mov_id, v_doc, auth.uid(),
          concat_ws(' · ', format('Saldo del pallet %s, ahora sobre el pallet %s', l.codigo_pallet, b.codigo_pallet), v_detalle));

  /* ---- Lo apartado viaja con los sacos (como al dividir) ---- */
  select coalesce(sum(r.peso_neto_kg), 0) into v_reservado
    from reservas r
   where r.lote_id = l.id and r.almacen_id = p_almacen_id and r.estado in ('activa','en_preparacion');
  v_libre := e.peso_neto_kg - v_reservado;
  v_mover := greatest(round(v_peso - greatest(v_libre, 0), 3), 0);
  for rv in
    select * from reservas
     where lote_id = l.id and almacen_id = p_almacen_id and estado in ('activa', 'en_preparacion')
     order by id
     for update
  loop
    exit when v_mover <= 0.0005;
    v_n := least(rv.peso_neto_kg, v_mover);
    if rv.peso_neto_kg - v_n <= 0.0005 then
      update reservas
         set lote_id = t.id, almacen_id = v_dest,
             observaciones = concat_ws(' · ', observaciones, format('Pasa al pallet %s con el saldo de %s (%s)', v_codigo, l.codigo_pallet, v_doc))
       where id = rv.id;
    else
      v_b := least(greatest(1, round(rv.bultos * v_n / rv.peso_neto_kg)::int), p_bultos);
      update reservas
         set peso_neto_kg = rv.peso_neto_kg - v_n, bultos = greatest(1, rv.bultos - v_b)
       where id = rv.id;
      insert into reservas (pedido_linea_id, lote_id, almacen_id, bultos, peso_neto_kg, estado,
                            vence_el, creado_por, observaciones)
      values (rv.pedido_linea_id, t.id, v_dest, v_b, v_n, rv.estado, rv.vence_el, auth.uid(),
              format('Parte de la reserva del pallet %s que pasó con su saldo (%s)', l.codigo_pallet, v_doc));
    end if;
    v_mover := v_mover - v_n;
  end loop;

  /* ---- Historial de los pallets ---- */
  perform registrar_evento('lotes', l.id, 'saldo_pasado',
    format('%s: %s · %s kg del saldo pasaron al pallet %s (como %s) en %s. Quedan %s · %s kg.%s',
           v_doc, texto_bultos(p_bultos), texto_kg(v_peso), b.codigo_pallet, v_codigo, v_almacen_b,
           texto_bultos(e.bultos - p_bultos), texto_kg(e.peso_neto_kg - v_peso), coalesce(' ' || v_detalle, '')),
    'info', jsonb_build_object('documento', v_doc, 'lote_destino_id', b.id, 'lote_parte_id', t.id,
                               'bultos', p_bultos, 'kg', v_peso));
  perform registrar_evento('lotes', b.id, 'saldo_recibido',
    format('%s: se le sumaron %s · %s kg del saldo del pallet %s (parte %s, producción del %s).%s',
           v_doc, texto_bultos(p_bultos), texto_kg(v_peso), l.codigo_pallet, v_codigo,
           to_char(l.fecha_produccion, 'DD/MM/YYYY'), coalesce(' ' || v_detalle, '')),
    'info', jsonb_build_object('documento', v_doc, 'lote_origen_id', l.id, 'lote_parte_id', t.id,
                               'bultos', p_bultos, 'kg', v_peso));
  if t.id <> b.id then
    perform registrar_evento('lotes', t.id, 'saldo_recibido',
      format('%s: %s con %s · %s kg del saldo del pallet %s, sobre el pallet %s en %s.%s',
             v_doc, case when v_nuevo then 'Nace' else 'Suma' end, texto_bultos(p_bultos), texto_kg(v_peso),
             l.codigo_pallet, b.codigo_pallet, v_almacen_b, coalesce(' ' || v_detalle, '')),
      'info', jsonb_build_object('documento', v_doc, 'lote_origen_id', l.id, 'lote_destino_id', b.id,
                                 'bultos', p_bultos, 'kg', v_peso));
  end if;

  return jsonb_build_object(
    'documento', v_doc, 'pallet', l.codigo_pallet, 'destino', b.codigo_pallet,
    'parte', v_codigo, 'lote_parte_id', t.id, 'nueva', v_nuevo, 'almacen', v_almacen_b,
    'bultos', p_bultos, 'kg', v_peso,
    'bultos_quedan', e.bultos - p_bultos, 'kg_quedan', e.peso_neto_kg - v_peso);
end;
$function$;

revoke all on function public.pallet_pasar_saldo(bigint, bigint, integer, numeric, bigint, text) from public, anon;
grant execute on function public.pallet_pasar_saldo(bigint, bigint, integer, numeric, bigint, text) to authenticated, service_role;
