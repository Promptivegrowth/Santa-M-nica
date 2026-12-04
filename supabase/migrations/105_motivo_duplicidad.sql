-- =====================================================================
--  105 · Motivo de ajuste «Duplicidad de registro» (Dany 03/12)
--  Para cuando un pallet, ingreso o salida quedó registrado dos veces.
--  Sirve para el ajuste que resta y para el que suma, igual que los
--  demás motivos de ajuste, y pide autorización como ellos.
-- =====================================================================
begin;

insert into motivos (ambito, codigo, nombre, requiere_autorizacion, activo, tipos_movimiento)
values ('ajuste', 'DUPLICIDAD', 'Duplicidad de registro', true, true,
        '{ajuste_positivo,ajuste_negativo}')
on conflict (ambito, codigo) do update
  set nombre = excluded.nombre,
      activo = true,
      tipos_movimiento = excluded.tipos_movimiento;

commit;

select id, codigo, nombre, requiere_autorizacion, activo, tipos_movimiento
from motivos where ambito = 'ajuste' order by nombre;
