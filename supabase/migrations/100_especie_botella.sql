-- ============================================================================
--  100 · ESPECIE BOTELLA (Dany 01/12)
-- ----------------------------------------------------------------------------
--  Dany: «en especie es BOTELLA». Los códigos 193-196 (formato BOTELLA) pasan a
--  una especie propia, BOTELLA, y el formato se llama «BOTELLA ENTERA», como en
--  su maestro de productos. La botella es pota (DOSIDICUS GIGAS), así que:
--   · la especie nueva lleva el mismo nombre científico e inglés: la proforma
--     sigue diciendo GIANT SQUID / DOSIDICUS GIGAS;
--   · donde la familia se arma «si es POTA, la familia es el formato», BOTELLA
--     va con POTA (si no, saldría «BOTELLA (botella)»);
--   · objetivos mensuales y cierre de producción la siguen sumando en POTA.
--  Generado desde las definiciones de producción; solo cambian esas líneas.
-- ============================================================================
begin;

insert into especies (nombre, activo, nombre_cientifico, nombre_ingles)
select 'BOTELLA', true, e.nombre_cientifico, e.nombre_ingles
  from especies e
 where e.nombre = 'POTA'
   and not exists (select 1 from especies x where x.nombre = 'BOTELLA');

update formatos set especie_id = (select id from especies where nombre = 'BOTELLA')
 where nombre = 'BOTELLA' and especie_id = (select id from especies where nombre = 'POTA');
update skus set especie_id = (select id from especies where nombre = 'BOTELLA')
 where formato_id = (select id from formatos where nombre in ('BOTELLA', 'BOTELLA ENTERA'))
   and especie_id = (select id from especies where nombre = 'POTA');

-- Como en el maestro de productos de Dany: ESPECIE BOTELLA, FORMATO «BOTELLA ENTERA»
-- (igual que BONITO ENTERO, CABALLA ENTERA, JUREL ENTERO). Nada depende del nombre viejo.
update formatos set nombre = 'BOTELLA ENTERA'
 where nombre = 'BOTELLA' and especie_id = (select id from especies where nombre = 'BOTELLA');

create or replace view v_margen_bruto_linea as
SELECT pkl.id AS packing_linea_id,
    pk.id AS packing_list_id,
    d.id AS despacho_id,
    ((d.fecha_salida AT TIME ZONE 'America/Lima'::text))::date AS fecha_salida,
    (date_trunc('month'::text, (d.fecha_salida AT TIME ZONE 'America/Lima'::text)))::date AS mes,
    p.id AS pedido_id,
    p.numero_proforma,
    p.cliente_id,
    COALESCE(c.nombre_corto, c.razon_social) AS cliente,
    s.id AS sku_id,
    s.codigo AS sku,
        CASE
            WHEN (esp.nombre = ANY (ARRAY['POTA'::text, 'BOTELLA'::text])) THEN f.nombre
            ELSE (((f.nombre || ' ('::text) || lower(esp.nombre)) || ')'::text)
        END AS familia,
    l.id AS lote_id,
    l.codigo_pallet,
    l.costo_origen,
    pkl.peso_neto_kg AS kg,
    a_dolares((pl.precio_tm * ((1)::numeric - (pl.descuento_pct / (100)::numeric))), p.moneda, p.tipo_cambio) AS precio_tm,
    ((a_dolares((pl.precio_tm * ((1)::numeric - (pl.descuento_pct / (100)::numeric))), p.moneda, p.tipo_cambio) * pkl.peso_neto_kg) / (1000)::numeric) AS venta,
    l.costo_unitario AS costo_kg,
    (l.costo_unitario * pkl.peso_neto_kg) AS costo,
        CASE
            WHEN (l.costo_unitario > (0)::numeric) THEN (((a_dolares((pl.precio_tm * ((1)::numeric - (pl.descuento_pct / (100)::numeric))), p.moneda, p.tipo_cambio) * pkl.peso_neto_kg) / (1000)::numeric) - (l.costo_unitario * pkl.peso_neto_kg))
            ELSE NULL::numeric
        END AS margen,
    (l.costo_unitario <= (0)::numeric) AS sin_costo
   FROM ((((((((((packing_lineas pkl
     JOIN packing_lists pk ON (((pk.id = pkl.packing_list_id) AND (pk.estado <> 'anulado'::estado_packing))))
     JOIN despachos d ON ((d.packing_list_id = pk.id)))
     JOIN pedido_lineas pl ON ((pl.id = pkl.pedido_linea_id)))
     JOIN pedidos p ON ((p.id = pl.pedido_id)))
     JOIN clientes c ON ((c.id = p.cliente_id)))
     JOIN lotes l ON ((l.id = pkl.lote_id)))
     JOIN sku_presentaciones sp ON ((sp.id = l.sku_presentacion_id)))
     JOIN skus s ON ((s.id = sp.sku_id)))
     JOIN especies esp ON ((esp.id = s.especie_id)))
     JOIN formatos f ON ((f.id = s.formato_id)));

create or replace view v_cobertura_familia as
WITH stock AS (
         SELECT v_anticuamiento.especie,
            v_anticuamiento.formato,
            sum(v_anticuamiento.fisico_kg) AS stock_kg,
            sum(v_anticuamiento.disponible_kg) AS disponible_kg,
            count(*) AS lotes
           FROM v_anticuamiento
          WHERE (v_anticuamiento.fisico_kg > (0)::numeric)
          GROUP BY v_anticuamiento.especie, v_anticuamiento.formato
        ), despachado AS (
         SELECT e.nombre AS especie,
            f.nombre AS formato,
            sum(pl.peso_neto_kg) AS despachado_kg
           FROM ((((((despachos d
             JOIN packing_lineas pl ON ((pl.packing_list_id = d.packing_list_id)))
             JOIN lotes l ON ((l.id = pl.lote_id)))
             JOIN sku_presentaciones sp ON ((sp.id = l.sku_presentacion_id)))
             JOIN skus s ON ((s.id = sp.sku_id)))
             JOIN formatos f ON ((f.id = s.formato_id)))
             JOIN especies e ON ((e.id = s.especie_id)))
          WHERE ((((d.fecha_salida AT TIME ZONE 'America/Lima'::text))::date >= ((date_trunc('month'::text, (now() AT TIME ZONE 'America/Lima'::text)) - '1 mon'::interval))::date) AND (((d.fecha_salida AT TIME ZONE 'America/Lima'::text))::date < (date_trunc('month'::text, (now() AT TIME ZONE 'America/Lima'::text)))::date))
          GROUP BY e.nombre, f.nombre
        ), junto AS (
         SELECT COALESCE(s.especie, d.especie) AS especie,
            COALESCE(s.formato, d.formato) AS formato,
            COALESCE(s.stock_kg, (0)::numeric) AS stock_kg,
            COALESCE(s.disponible_kg, (0)::numeric) AS disponible_kg,
            COALESCE(s.lotes, (0)::bigint) AS lotes,
            COALESCE(d.despachado_kg, (0)::numeric) AS despachado_mes_anterior_kg
           FROM (stock s
             FULL JOIN despachado d ON (((d.especie = s.especie) AND (d.formato = s.formato))))
        ), parametros_cobertura AS (
         SELECT param_num('cobertura_dias_mes'::text, (26)::numeric) AS dias_mes,
            param_num('cobertura_minima_dias'::text, (15)::numeric) AS minimo
        )
 SELECT j.especie,
    j.formato,
        CASE
            WHEN (j.especie = ANY (ARRAY['POTA'::text, 'BOTELLA'::text])) THEN j.formato
            ELSE (((j.formato || ' ('::text) || lower(j.especie)) || ')'::text)
        END AS familia,
    j.stock_kg,
    j.disponible_kg,
    j.lotes,
    j.despachado_mes_anterior_kg,
        CASE
            WHEN (j.despachado_mes_anterior_kg > (0)::numeric) THEN round(((j.stock_kg * pc.dias_mes) / j.despachado_mes_anterior_kg), 1)
            ELSE NULL::numeric
        END AS cobertura_dias,
        CASE
            WHEN ((j.stock_kg <= (0)::numeric) AND (j.despachado_mes_anterior_kg > (0)::numeric)) THEN 'agotada'::text
            WHEN (j.despachado_mes_anterior_kg <= (0)::numeric) THEN 'sin_movimiento'::text
            WHEN (((j.stock_kg * pc.dias_mes) / j.despachado_mes_anterior_kg) < pc.minimo) THEN 'baja'::text
            ELSE 'normal'::text
        END AS situacion,
    pc.dias_mes,
    pc.minimo AS minimo_dias
   FROM (junto j
     CROSS JOIN parametros_cobertura pc);

create or replace view v_produccion_necesidad_linea as
SELECT c.linea_id,
    c.pedido_id,
    p.numero_proforma,
    p.cliente_id,
    COALESCE(cl.nombre_corto, cl.razon_social) AS cliente,
    p.fecha_comprometida,
    c.prioridad,
    c.sku_presentacion_id,
    s.id AS sku_id,
    s.codigo AS sku_codigo,
    esp.nombre AS especie,
    f.nombre AS formato,
    s.corte,
    pr.descripcion AS presentacion,
        CASE
            WHEN (esp.nombre = ANY (ARRAY['POTA'::text, 'BOTELLA'::text])) THEN f.nombre
            ELSE (((f.nombre || ' ('::text) || lower(esp.nombre)) || ')'::text)
        END AS familia,
    c.pedido_kg,
    c.despachado_kg,
    c.reservado_kg,
    c.pendiente_kg,
    c.con_stock_kg,
    c.backorder_kg AS producir_kg
   FROM (((((((v_pedido_linea_cobertura c
     JOIN pedidos p ON ((p.id = c.pedido_id)))
     JOIN clientes cl ON ((cl.id = p.cliente_id)))
     JOIN sku_presentaciones sp ON ((sp.id = c.sku_presentacion_id)))
     JOIN skus s ON ((s.id = sp.sku_id)))
     JOIN especies esp ON ((esp.id = s.especie_id)))
     JOIN formatos f ON ((f.id = s.formato_id)))
     JOIN presentaciones pr ON ((pr.id = sp.presentacion_id)))
  WHERE (c.backorder_kg > (0)::numeric);

create or replace view v_stock_condicion as
WITH abiertos AS (
         SELECT d.lote_id,
            bool_or((d.estado = 'inmovilizado'::estado_dictamen)) AS hay_inmovilizado,
            bool_or(COALESCE(m.condiciona_venta, false)) AS hay_condicion,
            bool_or((d.estado = 'observado'::estado_dictamen)) AS hay_observado,
            string_agg(DISTINCT (COALESCE(m.nombre, 'Sin tipificar'::text) || COALESCE((' · '::text || NULLIF(TRIM(BOTH FROM d.motivo_texto), ''::text)), ''::text)), ' / '::text) AS motivos,
            string_agg(DISTINCT m.nombre, ' / '::text) FILTER (WHERE m.condiciona_venta) AS condicion_venta,
            count(*) AS dictamenes,
            min(d.emitido_en) AS desde
           FROM (dictamenes_calidad d
             LEFT JOIN motivos m ON ((m.id = d.motivo_id)))
          WHERE (d.vigente AND (d.estado <> 'liberado'::estado_dictamen))
          GROUP BY d.lote_id
        )
 SELECT a.lote_id,
    a.almacen_id,
    a.almacen,
    a.codigo_pallet,
    l.codigo_lote,
    a.sku_codigo,
    a.especie,
    a.formato,
    a.corte,
        CASE
            WHEN (a.especie = ANY (ARRAY['POTA'::text, 'BOTELLA'::text])) THEN a.formato
            ELSE (((a.formato || ' ('::text) || lower(a.especie)) || ')'::text)
        END AS familia,
    a.fisico_kg,
    a.valor,
    a.fecha_produccion,
    a.fecha_vencimiento,
        CASE
            WHEN ab.hay_inmovilizado THEN 'inmovilizado'::text
            WHEN ab.hay_condicion THEN 'condicionado'::text
            WHEN ab.hay_observado THEN 'observado'::text
            ELSE 'en_espera'::text
        END AS condicion,
    ab.condicion_venta,
    ab.motivos,
    ab.dictamenes,
    ab.desde,
    (((now() AT TIME ZONE 'America/Lima'::text))::date - ((ab.desde AT TIME ZONE 'America/Lima'::text))::date) AS dias_en_condicion
   FROM ((v_anticuamiento a
     JOIN abiertos ab ON ((ab.lote_id = a.lote_id)))
     JOIN lotes l ON ((l.id = a.lote_id)))
  WHERE (a.fisico_kg > (0)::numeric);

create or replace view v_stock_por_vencer as
SELECT a.lote_id,
    a.almacen_id,
    a.almacen,
    a.codigo_pallet,
    l.codigo_lote,
    a.sku_codigo,
    a.especie,
    a.formato,
    a.corte,
        CASE
            WHEN (a.especie = ANY (ARRAY['POTA'::text, 'BOTELLA'::text])) THEN a.formato
            ELSE (((a.formato || ' ('::text) || lower(a.especie)) || ')'::text)
        END AS familia,
    a.fisico_kg,
    a.disponible_kg,
    a.valor,
    a.fecha_produccion,
    a.vida_util_meses,
    a.fecha_vencimiento,
    (a.fecha_vencimiento - ((now() AT TIME ZONE 'America/Lima'::text))::date) AS dias_restantes,
        CASE
            WHEN (a.fecha_vencimiento < ((now() AT TIME ZONE 'America/Lima'::text))::date) THEN 'vencido'::text
            ELSE 'por_vencer'::text
        END AS situacion,
    c.condicion
   FROM ((v_anticuamiento a
     JOIN lotes l ON ((l.id = a.lote_id)))
     LEFT JOIN v_stock_condicion c ON (((c.lote_id = a.lote_id) AND (c.almacen_id = a.almacen_id))))
  WHERE ((a.fisico_kg > (0)::numeric) AND (a.fecha_vencimiento <= (((now() AT TIME ZONE 'America/Lima'::text))::date + (param_num('vencimiento_aviso_dias'::text, (90)::numeric))::integer)));

CREATE OR REPLACE FUNCTION public.objetivos_erp(p_anio integer)
 RETURNS TABLE(fuente text, mes integer, valor numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_hoy date := (now() at time zone 'America/Lima')::date;
begin
  if not puede_ver_objetivos() then
    return;
  end if;

  return query
  with meses as (
    select m, make_date(p_anio, m, 1) as inicio, (make_date(p_anio, m, 1) + interval '1 month')::date as fin
      from generate_series(1, 12) m
     where make_date(p_anio, m, 1) <= v_hoy
  ),
  ingresos as (
    select (k.fecha at time zone 'America/Lima')::date as dia, l.proceso::text as proceso,
           case when k.especie = 'BOTELLA' then 'pota'   -- 100: la botella es pota
                when k.especie in ('POTA', 'BONITO', 'MERLUZA') then lower(k.especie) else 'otras' end as especie,
           k.formato, k.entrada_kg
      from v_kardex k join lotes l on l.id = k.lote_id
     where k.tipo = 'ingreso'
       and k.documento_tipo is distinct from 'inventario_inicial'   -- 080: el saldo inicial no es producción
       and (k.fecha at time zone 'America/Lima')::date >= make_date(p_anio, 1, 1)
       and (k.fecha at time zone 'America/Lima')::date <  make_date(p_anio + 1, 1, 1)
  ),
  produccion as (
    --  Todas las combinaciones, aunque el mes no tenga ingresos: cero es un dato.
    select 'pt_' || pr.proceso || '_' || es.especie as fuente, ms.m,
           coalesce((select sum(i.entrada_kg) from ingresos i
                      where i.proceso = pr.proceso and i.especie = es.especie
                        and i.dia >= ms.inicio and i.dia < ms.fin), 0) / 1000 as valor
      from meses ms
      cross join (values ('propia'), ('maquila')) pr(proceso)
      cross join (values ('pota'), ('bonito'), ('merluza'), ('otras')) es(especie)
  ),
  precocido as (
    select 'tn_precocido', ms.m,
           coalesce((select sum(i.entrada_kg) from ingresos i
                      where i.proceso = 'propia' and i.formato = 'PRECOCIDOS'
                        and i.dia >= ms.inicio and i.dia < ms.fin), 0) / 1000
      from meses ms
  ),
  despachado as (
    select (d.fecha_salida at time zone 'America/Lima')::date as dia, d.id,
           (select coalesce(sum(pkl.peso_neto_kg), 0) from packing_lineas pkl
             where pkl.packing_list_id = d.packing_list_id) as kg
      from despachos d
      join packing_lists pk on pk.id = d.packing_list_id and pk.estado <> 'anulado'
  ),
  embarques as (
    select 'tn_embarcadas', ms.m,
           coalesce((select sum(kg) from despachado x where x.dia >= ms.inicio and x.dia < ms.fin), 0) / 1000
      from meses ms
    union all
    select 'contenedores', ms.m,
           (select count(*) from despachado x where x.dia >= ms.inicio and x.dia < ms.fin)::numeric
      from meses ms
  ),
  saldos as (
    --  Stock a una fecha = todo lo que entró menos todo lo que salió antes.
    select a.tipo::text as tipo_almacen, a.codigo, (k.fecha at time zone 'America/Lima')::date as dia,
           coalesce(k.entrada_kg, 0) - coalesce(k.salida_kg, 0) as neto
      from v_kardex k join almacenes a on a.id = k.almacen_id
  ),
  inventario as (
    select 'inv_stm', ms.m, coalesce((select sum(neto) from saldos s where s.tipo_almacen = 'propio' and s.dia < ms.inicio), 0) / 1000
      from meses ms
    union all
    select 'inv_freeko', ms.m, coalesce((select sum(neto) from saldos s where s.codigo = 'FREEKO' and s.dia < ms.inicio), 0) / 1000
      from meses ms
    union all
    select 'inv_otros', ms.m, coalesce((select sum(neto) from saldos s where s.tipo_almacen <> 'propio' and s.codigo <> 'FREEKO' and s.dia < ms.inicio), 0) / 1000
      from meses ms
    union all
    --  Al cierre del mes; si el mes está en curso, a hoy.
    select 'tn_alm_ext', ms.m, coalesce((select sum(neto) from saldos s where s.tipo_almacen <> 'propio' and s.dia < ms.fin), 0) / 1000
      from meses ms
  )
  select * from produccion
  union all select * from precocido
  union all select * from embarques
  union all select * from inventario;
end $function$;

CREATE OR REPLACE FUNCTION public.cierre_erp(p_anio integer, p_mes integer)
 RETURNS TABLE(especie text, prod_real numeric, stock_inicial numeric, ventas numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_desde date := make_date(p_anio, p_mes, 1);
  v_hasta date := (make_date(p_anio, p_mes, 1) + interval '1 month')::date;
begin
  --  100: la botella (especie BOTELLA) cuenta en la categoría POTA del cierre.
  if not puede_ver_objetivos() then return; end if;
  return query
  with esp as (select distinct c.especie from cierre_categorias c where c.especie is not null and c.activo),
  k as (
    select case when k.especie = 'BOTELLA' then 'POTA' else k.especie end as esp, (k.fecha at time zone 'America/Lima')::date as dia, k.tipo,
           coalesce(k.entrada_kg, 0) as entra, coalesce(k.salida_kg, 0) as sale,
           --  080: el saldo con que arrancó el sistema no es producción del mes.
           coalesce(k.documento_tipo = 'inventario_inicial', false) as inicial
      from v_kardex k
     where case when k.especie = 'BOTELLA' then 'POTA' else k.especie end in (select e.especie from esp e)
  ),
  vent as (
    select case when esp_.nombre = 'BOTELLA' then 'POTA' else esp_.nombre end as esp, coalesce(sum(pkl.peso_neto_kg), 0) as kg
      from despachos d
      join packing_lists pk on pk.id = d.packing_list_id and pk.estado <> 'anulado'
      join packing_lineas pkl on pkl.packing_list_id = pk.id
      join lotes l on l.id = pkl.lote_id
      join sku_presentaciones sp on sp.id = l.sku_presentacion_id
      join skus s on s.id = sp.sku_id
      join especies esp_ on esp_.id = s.especie_id
     where (d.fecha_salida at time zone 'America/Lima')::date >= v_desde
       and (d.fecha_salida at time zone 'America/Lima')::date <  v_hasta
     group by case when esp_.nombre = 'BOTELLA' then 'POTA' else esp_.nombre end
  )
  select e.especie,
         round(coalesce((select sum(entra) from k where k.esp = e.especie and k.tipo = 'ingreso' and not k.inicial
                           and k.dia >= v_desde and k.dia < v_hasta), 0) / 1000, 3),
         round(coalesce((select sum(entra - sale) from k where k.esp = e.especie
                           and (k.dia < v_desde or (k.inicial and k.dia < v_hasta))), 0) / 1000, 3),
         round(coalesce((select v.kg from vent v where v.esp = e.especie), 0) / 1000, 3)
    from esp e;
end $function$;

-- Comprobación: 4 códigos en BOTELLA, 0 en POTA con formato de botella, familia «BOTELLA ENTERA».
select (select count(*) from skus s join especies e on e.id = s.especie_id where e.nombre = 'BOTELLA') as skus_botella,
       (select count(*) from skus s join especies e on e.id = s.especie_id join formatos f on f.id = s.formato_id
         where e.nombre = 'POTA' and f.nombre like 'BOTELLA%') as botella_en_pota,
       (select string_agg(distinct familia || ' / ' || especie, ', ') from v_cobertura_familia where formato like 'BOTELLA%') as familia;

commit;
