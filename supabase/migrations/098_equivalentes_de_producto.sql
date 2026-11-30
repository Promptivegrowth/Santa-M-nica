-- ============================================================================
--  098 · EQUIVALENTES DE UN PRODUCTO (Isaac, 30/11)
-- ============================================================================
--  «Filete B» y «Filete L-P» son el mismo producto con otro nombre: el
--  cliente pide L-P y en Almacén está como B (o al revés), y Almacén despacha
--  cualquiera de los dos. Hasta hoy «Incluir SKU equivalentes» solo ofrecía
--  la misma especie y el MISMO corte, y «"B" 2000-4000» no es el mismo corte
--  que «"L-P" 2000-4000».
--
--  Cada producto guarda ahora sus equivalentes declarados. La relación es en
--  los dos sentidos: fijar_sku_equivalentes() la escribe en ambos productos a
--  la vez. Solo dentro de la misma especie.
--
--  Al comprometer, la línea del pedido sigue siendo lo que pidió el cliente;
--  la reserva anota qué se pidió y qué se apartó (064). Los embarques se
--  programan por la línea del pedido: nada se confunde.
--
--  Se dejan cargados los pares de la misma talla (B ↔ L-P). Re-ejecutable.
-- ============================================================================

alter table skus add column if not exists equivalentes bigint[] not null default '{}';
comment on column skus.equivalentes is
  'Productos equivalentes declarados (098): al comprometer, «Incluir SKU equivalentes» ofrece también sus pallets. Simétrico.';

create or replace function fijar_sku_equivalentes(p_sku bigint, p_equivalentes bigint[])
returns void language plpgsql security definer set search_path = public as $$
declare
  v_rol      rol_usuario;
  v_sku      record;
  v_nuevos   bigint[];
  v_antes    bigint[];
  v_otro     record;
begin
  select rol into v_rol from usuarios where id = auth.uid();
  if v_rol is null or v_rol not in ('gerencia', 'operaciones', 'comercial') then
    raise exception 'Los equivalentes de un producto los fijan Gerencia, Operaciones o Comercial.'
      using errcode = 'insufficient_privilege';
  end if;

  select id, codigo, corte, especie_id, equivalentes into v_sku from skus where id = p_sku for update;
  if not found then raise exception 'Ese producto ya no existe.'; end if;

  select coalesce(array_agg(distinct x order by x), '{}') into v_nuevos
    from unnest(coalesce(p_equivalentes, '{}')) x where x <> p_sku;

  for v_otro in select s.id, s.codigo, s.corte, s.especie_id from skus s where s.id = any(v_nuevos) loop
    if v_otro.especie_id is distinct from v_sku.especie_id then
      raise exception 'El producto % (%) es de otra especie: solo se declaran equivalentes de la misma especie.',
        v_otro.codigo, v_otro.corte;
    end if;
  end loop;
  if (select count(*) from skus where id = any(v_nuevos)) <> coalesce(array_length(v_nuevos, 1), 0) then
    raise exception 'Alguno de los productos elegidos ya no existe. Recargue la pantalla.';
  end if;

  v_antes := coalesce(v_sku.equivalentes, '{}');

  -- Los que dejan de ser equivalentes: se quita la relación del otro lado.
  update skus set equivalentes = array_remove(equivalentes, p_sku)
   where id = any(v_antes) and not (id = any(v_nuevos));
  -- Los nuevos: se agrega la relación del otro lado.
  update skus set equivalentes = (select array_agg(distinct x order by x) from unnest(equivalentes || p_sku) x)
   where id = any(v_nuevos) and not (p_sku = any(equivalentes));
  update skus set equivalentes = v_nuevos where id = p_sku;

  perform registrar_evento('skus', p_sku, 'equivalentes',
    format('Equivalentes de %s (%s): %s.', v_sku.codigo, v_sku.corte,
      coalesce((select string_agg(codigo || ' ' || corte, ', ' order by codigo) from skus where id = any(v_nuevos)), 'ninguno')),
    'info', jsonb_build_object('antes', to_jsonb(v_antes), 'ahora', to_jsonb(v_nuevos)));
end $$;

comment on function fijar_sku_equivalentes(bigint, bigint[]) is
  'Fija los equivalentes de un producto en los dos sentidos (098). Misma especie. Gerencia, Operaciones o Comercial.';
revoke all on function fijar_sku_equivalentes(bigint, bigint[]) from public, anon;
grant execute on function fijar_sku_equivalentes(bigint, bigint[]) to authenticated;

/* Filete B ↔ Filete L-P, por talla (Isaac, 30/11). Se suman a lo que hubiera. */
do $$
declare par record;
begin
  for par in
    select b.id b_id, l.id l_id
      from (values ('27','180'), ('23','181'), ('24','182'), ('25','183'), ('162','184'), ('26','189')) v(cb, cl)
      join skus b on b.codigo = v.cb
      join skus l on l.codigo = v.cl
     where b.especie_id = l.especie_id
  loop
    update skus set equivalentes = (select array_agg(distinct x order by x) from unnest(equivalentes || par.l_id) x) where id = par.b_id;
    update skus set equivalentes = (select array_agg(distinct x order by x) from unnest(equivalentes || par.b_id) x) where id = par.l_id;
  end loop;
end $$;
