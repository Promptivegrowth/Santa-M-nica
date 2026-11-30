-- ============================================================================
--  096 · SACOS ALTERNATIVOS TAMBIÉN EN LA COTIZACIÓN (Isaac, 30/11)
-- ============================================================================
--  Los sacos alternativos (093) solo se podían elegir en el pedido. Isaac
--  quiere elegirlos ya en la cotización: la cotización los imprime y, al
--  convertirla en pedido, pasan a la línea del pedido.
--
--  Solo agrega una columna (vacía) a las líneas de cotización. No cambia ni
--  borra ningún dato. Re-ejecutable.
-- ============================================================================

alter table cotizacion_lineas add column if not exists sacos_alternativos_kg numeric(6,2)[];

comment on column cotizacion_lineas.sacos_alternativos_kg is
  'Otros pesos de saco que el cliente acepta para esta línea (096). Pasan al pedido al convertir la cotización.';

-- Para que la API vea la columna nueva sin esperar.
notify pgrst, 'reload schema';
