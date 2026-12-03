-- ============================================================================
--  104 · PRIORIDAD DE SALIDA (Oliver, «Mejora en ERP Ventas», 03/12)
-- ----------------------------------------------------------------------------
--  «Queremos que haya forma de que nos lleguen alertas del producto que tiene
--   más de 6 [meses] de fabricación en stock, para poder darle prioridad de
--   salida.»
--
--   · Parámetro prioridad_salida_meses (6), editable por Gerencia en
--     Configuración.
--   · v_prioridad_salida: POR PRODUCTO (SKU), lo que lleva en stock al menos
--     esos meses desde su fabricación. Lo vencido no entra: ya no se vende,
--     tiene su propio aviso.
--   · prioridad_salida_avisar(): un único aviso en Alertas cada mañana, que
--     se cierra solo cuando no queda ninguno.
--   · v_alertas_principales: séptima tarjeta. La de cobertura apunta ahora a
--     /almacenes/existencias/lotes, donde se mudó ese cuadro.
-- ============================================================================
begin;

insert into parametros (clave, valor, tipo_dato, grupo, etiqueta, descripcion, unidad, editable_por) values
  ('prioridad_salida_meses', '6', 'numero', 'inventario', 'Prioridad de salida',
   'Desde cuántos meses de fabricación un producto en stock pasa a «prioridad de salida» y avisa en Alertas (Oliver, 03/12).',
   'meses', 'gerencia')
on conflict (clave) do nothing;

create or replace view v_prioridad_salida as
select a.sku_codigo,
       a.especie,
       a.familia,
       a.formato,
       a.corte,
       count(distinct a.lote_id)            as pallets,
       sum(a.fisico_kg)                     as fisico_kg,
       sum(a.disponible_kg)                 as disponible_kg,
       sum(a.valor)                         as valor,
       min(a.fecha_produccion)              as fabricado_desde,
       round(max(a.meses_almacenado), 1)    as meses_max,
       param_num('prioridad_salida_meses', 6)::integer as umbral_meses
  from v_anticuamiento a
 where a.fisico_kg > 0
   and a.situacion_vida_util <> 'vencido'
   and a.meses_almacenado >= param_num('prioridad_salida_meses', 6)
 group by a.sku_codigo, a.especie, a.familia, a.formato, a.corte;

comment on view v_prioridad_salida is
  'Productos (SKU) con stock fabricado hace al menos «prioridad_salida_meses» meses, sin contar lo vencido: lo que hay que vender primero.';
revoke all on v_prioridad_salida from anon;

create or replace function prioridad_salida_avisar()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_n int;
  v_tm numeric;
  v_lista text;
begin
  select count(*), coalesce(sum(fisico_kg), 0) / 1000 into v_n, v_tm from v_prioridad_salida;

  --  En el mensaje, los ocho que más pesan; el resto está en el detalle.
  select string_agg(format('%s %s (%s TM)', sku_codigo, coalesce(corte, ''), to_char(fisico_kg / 1000, 'FM999G990D0')),
                    ', ' order by fisico_kg desc)
    into v_lista
    from (select * from v_prioridad_salida order by fisico_kg desc limit 8) x;

  if v_n = 0 then
    update alertas set atendida = true
     where titulo = 'Productos con prioridad de salida' and not atendida;
    return 0;
  end if;

  perform alerta_resumen('inventario', 'Productos con prioridad de salida', 'advertencia',
    format('%s producto(s) con %s TM fabricadas hace más de %s meses: darles prioridad de salida. Los mayores: %s.',
           v_n, to_char(v_tm, 'FM999G990D0'), param_num('prioridad_salida_meses', 6)::integer, v_lista));
  return v_n;
end $$;

comment on function prioridad_salida_avisar is
  'Deja abierto un único aviso con los productos de prioridad de salida (v_prioridad_salida). Se cierra solo cuando no queda ninguno.';
revoke all on function prioridad_salida_avisar() from public, anon;
grant execute on function prioridad_salida_avisar() to authenticated, service_role;

select cron.unschedule('avisar_prioridad_salida')
 where exists (select 1 from cron.job where jobname = 'avisar_prioridad_salida');
select cron.schedule('avisar_prioridad_salida', '22 11 * * *', $$select prioridad_salida_avisar()$$);

create or replace view v_alertas_principales as
 WITH venc AS (
         SELECT count(*) FILTER (WHERE v_stock_por_vencer.situacion = 'por_vencer'::text) AS por_vencer,
            COALESCE(sum(v_stock_por_vencer.fisico_kg) FILTER (WHERE v_stock_por_vencer.situacion = 'por_vencer'::text), 0::numeric) AS kg,
            count(*) FILTER (WHERE v_stock_por_vencer.situacion = 'vencido'::text) AS vencidos,
            COALESCE(sum(v_stock_por_vencer.fisico_kg) FILTER (WHERE v_stock_por_vencer.situacion = 'vencido'::text), 0::numeric) AS kg_vencido
           FROM v_stock_por_vencer
        ), cond AS (
         SELECT count(*) AS n,
            COALESCE(sum(v_stock_condicion.fisico_kg), 0::numeric) AS kg,
            COALESCE(sum(v_stock_condicion.fisico_kg) FILTER (WHERE v_stock_condicion.condicion = 'condicionado'::text), 0::numeric) AS kg_nacional
           FROM v_stock_condicion
        ), cob AS (
         SELECT count(*) FILTER (WHERE v_cobertura_familia.situacion = 'agotada'::text) AS agotadas,
            count(*) FILTER (WHERE v_cobertura_familia.situacion = 'baja'::text) AS bajas
           FROM v_cobertura_familia
        ), ped AS (
         SELECT count(*) FILTER (WHERE v_control_pedidos.tiene_stock) AS con_stock,
            COALESCE(sum(v_control_pedidos.tm_con_stock) FILTER (WHERE v_control_pedidos.tiene_stock), 0::numeric) AS tm_con_stock,
            count(*) FILTER (WHERE v_control_pedidos.en_backorder) AS en_backorder,
            COALESCE(sum(v_control_pedidos.tm_backorder) FILTER (WHERE v_control_pedidos.en_backorder), 0::numeric) AS tm_backorder
           FROM v_control_pedidos
          WHERE v_control_pedidos.situacion_control = 'por_atender'::text
        ), dem AS (
         SELECT count(*) FILTER (WHERE v_demora_pedidos.incumple_programacion) AS sin_programar,
            count(*) FILTER (WHERE v_demora_pedidos.incumple_despacho) AS sin_salir,
            count(*) FILTER (WHERE v_demora_pedidos.incumple_programacion OR v_demora_pedidos.incumple_despacho) AS n
           FROM v_demora_pedidos
        ), pri AS (
         SELECT count(*) AS n,
            COALESCE(sum(v_prioridad_salida.fisico_kg), 0::numeric) AS kg,
            COALESCE(sum(v_prioridad_salida.pallets), 0::numeric) AS pallets
           FROM v_prioridad_salida
        )
 SELECT 1 AS orden,
    'por_vencer'::text AS clave,
    'Productos próximos a vencer'::text AS titulo,
        CASE
            WHEN venc.vencidos > 0 THEN 'critica'::text
            WHEN venc.por_vencer > 0 THEN 'advertencia'::text
            ELSE 'ok'::text
        END AS severidad,
    round(venc.kg / 1000::numeric, 1) AS cifra,
    'TM'::text AS unidad,
    format('%s pallets en los próximos %s días · %s TM ya vencidas'::text, venc.por_vencer, param_num('vencimiento_aviso_dias'::text, 90::numeric)::integer, to_char(venc.kg_vencido / 1000::numeric, 'FM999G990D0'::text)) AS detalle,
    '/almacenes/alertas#por-vencer'::text AS ruta,
    'Stock por vencer'::text AS aviso
   FROM venc
UNION ALL
 SELECT 2 AS orden,
    'condicion'::text AS clave,
    'Stock observado, inmovilizado o condicionado'::text AS titulo,
        CASE
            WHEN cond.n > 0 THEN 'advertencia'::text
            ELSE 'ok'::text
        END AS severidad,
    round(cond.kg / 1000::numeric, 1) AS cifra,
    'TM'::text AS unidad,
    format('%s pallets · %s TM disponibles solo para mercado nacional'::text, cond.n, to_char(cond.kg_nacional / 1000::numeric, 'FM999G990D0'::text)) AS detalle,
    '/almacenes/alertas#condicion'::text AS ruta,
    'Stock observado, inmovilizado o condicionado'::text AS aviso
   FROM cond
UNION ALL
 SELECT 3 AS orden,
    'cobertura'::text AS clave,
    'Familias con baja cobertura'::text AS titulo,
        CASE
            WHEN cob.agotadas > 0 THEN 'critica'::text
            WHEN cob.bajas > 0 THEN 'advertencia'::text
            ELSE 'ok'::text
        END AS severidad,
    cob.agotadas + cob.bajas AS cifra,
    'familias'::text AS unidad,
    format('%s agotadas · %s por debajo de %s días'::text, cob.agotadas, cob.bajas, param_num('cobertura_minima_dias'::text, 15::numeric)::integer) AS detalle,
    '/almacenes/existencias/lotes#cobertura'::text AS ruta,
    'Familias con baja cobertura'::text AS aviso
   FROM cob
UNION ALL
 SELECT 4 AS orden,
    'pendientes_con_stock'::text AS clave,
    'Pedidos pendientes que sí tienen stock'::text AS titulo,
        CASE
            WHEN ped.con_stock > 0 THEN 'advertencia'::text
            ELSE 'ok'::text
        END AS severidad,
    ped.con_stock AS cifra,
    'pedidos'::text AS unidad,
    format('%s TM en cámara listas para despachar'::text, to_char(ped.tm_con_stock, 'FM999G999G990D0'::text)) AS detalle,
    '/ventas/control?vista=pendientes'::text AS ruta,
    'Pedidos pendientes con stock'::text AS aviso
   FROM ped
UNION ALL
 SELECT 5 AS orden,
    'backorder'::text AS clave,
    'Backorder por falta de stock'::text AS titulo,
        CASE
            WHEN ped.en_backorder > 0 THEN 'advertencia'::text
            ELSE 'ok'::text
        END AS severidad,
    round(ped.tm_backorder, 1) AS cifra,
    'TM'::text AS unidad,
    format('%s pedidos esperan producción'::text, ped.en_backorder) AS detalle,
    '/produccion'::text AS ruta,
    'Backorder por falta de stock'::text AS aviso
   FROM ped
UNION ALL
 SELECT 6 AS orden,
    'fuera_de_tiempo'::text AS clave,
    'Pedidos y despachos fuera de tiempo'::text AS titulo,
        CASE
            WHEN dem.n > 0 THEN 'critica'::text
            ELSE 'ok'::text
        END AS severidad,
    dem.n AS cifra,
    'pedidos'::text AS unidad,
    format('%s sin programar a tiempo · %s programados sin salir'::text, dem.sin_programar, dem.sin_salir) AS detalle,
    '/ventas/tiempos?completos=incumplen'::text AS ruta,
    'Pedidos fuera de los tiempos establecidos'::text AS aviso
   FROM dem
UNION ALL
 SELECT 7 AS orden,
    'prioridad_salida'::text AS clave,
    'Productos con prioridad de salida'::text AS titulo,
        CASE
            WHEN pri.n > 0 THEN 'advertencia'::text
            ELSE 'ok'::text
        END AS severidad,
    round(pri.kg / 1000::numeric, 1) AS cifra,
    'TM'::text AS unidad,
    format('%s productos · %s pallets con más de %s meses de fabricación'::text, pri.n, pri.pallets, param_num('prioridad_salida_meses'::text, 6::numeric)::integer) AS detalle,
    '/almacenes/alertas#prioridad-salida'::text AS ruta,
    'Productos con prioridad de salida'::text AS aviso
   FROM pri;

--  El aviso de hoy, sin esperar a mañana.
select prioridad_salida_avisar();

commit;

select clave, cifra, unidad, detalle, ruta from v_alertas_principales order by orden;
