'use server';

/**
 * ============================================================================
 *  PACKING LIST Y PLANO DE ESTIBA
 * ============================================================================
 *  QUÉ ES EL PLANO Y POR QUÉ IMPORTA QUE SE PUEDA EDITAR
 *
 *  El plano dice cuántos sacos de cada lote van en cada fila del contenedor.
 *  El sistema lo propone solo, con criterio FIFO: el lote más antiguo se carga
 *  primero, y por lo tanto queda al fondo. Eso está bien como punto de partida
 *  y mal como imposición, porque en el muelle mandan cosas que el programa no
 *  sabe:
 *
 *    · Lo que se descarga primero en destino tiene que ir en la puerta.
 *    · Si un lote lleva muestra para análisis, va accesible.
 *    · Un cambio de última hora —un pallet que no pasó calidad— obliga a
 *      recolocar todo lo demás.
 *
 *  Por eso ahora el plano se edita casilla por casilla. Lo que NO se puede es
 *  guardar un plano imposible, y de eso se encarga esta capa:
 *
 *    1. Ningún lote puede llevar más sacos repartidos de los que tiene.
 *    2. Ninguna fila puede pasar de su cupo de sacos.
 *    3. No se pueden usar más filas de las que tiene el contenedor.
 *    4. La suma total tiene que cuadrar con los bultos del packing.
 *
 *  Se comprueban las cuatro AQUÍ, en el servidor, aunque la pantalla ya avise
 *  mientras se escribe: la pantalla es una comodidad, esto es la garantía.
 * ============================================================================
 */
import { revalidatePath } from 'next/cache';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { PUEDEN_PACKING, mensajeNoPuede, mensajeDeBase } from '@/lib/permisosLogistica';
import { normalizarNumeroPacking, problemaNumeroPacking } from '@/lib/numeroPacking';
import { traerTodo } from '@/lib/traerTodo';
import { numeroDePallet } from '@/lib/palletPartes';
import { cargarSalidas } from '@/lib/bodegasSalidaServidor';
import { ROLES_LIBERAN_CUALQUIER_RESERVA, listaDeRoles } from '@/lib/permisosVentas';
import { reacomodarPlano } from '@/lib/planoEstiba';

export type Resultado =
  | { ok: true; mensaje: string }
  | { ok: false; mensaje: string; detalles?: string[] };

const PUEDEN_EDITAR: string[] = PUEDEN_PACKING;

function refrescar(packingId: number) {
  revalidatePath('/logistica/packing');
  revalidatePath(`/logistica/packing/${packingId}`);
  revalidatePath('/logistica/despachos');
  revalidatePath('/reportes');
}

async function autorizar() {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { error: 'Su sesión caducó. Vuelva a entrar.' };
  if (!PUEDEN_EDITAR.includes(usuario.rol)) {
    return { error: mensajeNoPuede(usuario.rol, 'modificar packing lists', PUEDEN_EDITAR) };
  }
  return { usuario };
}

/**
 * ¿La base ya sabe de qué almacén sale cada pallet cargado (095)?
 *
 * Mientras no, un pallet solo se carga desde la bodega del embarque —el
 * despacho lo descuenta de ahí— y los de otras bodegas se ven en la lista
 * pero piden traslado antes. Apenas se aplique la 095 se cargan de cualquier
 * almacén, sin volver a publicar la aplicación.
 */
export async function packingVariosAlmacenes(): Promise<boolean> {
  const supabase = await crearClienteServidor();
  const { error } = await supabase.from('packing_lineas').select('almacen_id').limit(1);
  return !error;
}

/** Un packing cerrado ya se despachó: su plano es historia, no borrador. */
async function comprobarAbierto(packingId: number) {
  const supabase = await crearClienteServidor();
  const { data } = await supabase
    .from('packing_lists')
    .select('estado, codigo, filas_contenedor, sacos_por_fila')
    .eq('id', packingId)
    .maybeSingle();

  if (!data) return { error: 'Ese packing list ya no existe.' };
  if (data.estado === 'cerrado') {
    return { error: `El packing ${data.codigo} ya fue despachado: su plano no se puede cambiar.` };
  }
  if (data.estado === 'anulado') {
    return { error: `El packing ${data.codigo} está anulado.` };
  }
  return { packing: data };
}

/* ==========================================================================
   EL PLANO
   ========================================================================== */

export type CeldaPlano = { lote_id: number; fila: number; sacos: number };

/**
 * Dany (01/12): el plano sigue a lo cargado. Después de agregar o quitar un
 * pallet, o de cambiar filas o sacos por fila, se reacomoda conservando su
 * orden (ver src/lib/planoEstiba.ts) y se guarda de una vez (103). Devuelve
 * una frase para el mensaje, o '' si no hubo nada que decir.
 */
async function reacomodar(packingId: number): Promise<string> {
  const supabase = await crearClienteServidor();
  const [{ data: pk }, { data: lineas }, { data: celdas }] = await Promise.all([
    supabase.from('packing_lists').select('filas_contenedor, sacos_por_fila').eq('id', packingId).maybeSingle(),
    supabase.from('packing_lineas').select('lote_id, bultos, lotes(fecha_produccion)').eq('packing_list_id', packingId),
    supabase.from('plano_estiba').select('lote_id, fila, sacos').eq('packing_list_id', packingId),
  ]);
  if (!pk) return '';
  //  Un pallet puede ir en varias líneas (de varios almacenes): en el plano es uno.
  const porLote = new Map<number, { lote_id: number; bultos: number; fecha: string }>();
  for (const l of lineas ?? []) {
    const lote = Array.isArray(l.lotes) ? l.lotes[0] : l.lotes;
    const x = porLote.get(Number(l.lote_id)) ?? { lote_id: Number(l.lote_id), bultos: 0, fecha: String(lote?.fecha_produccion ?? '') };
    x.bultos += Number(l.bultos ?? 0);
    porLote.set(x.lote_id, x);
  }
  const filas = Number(pk.filas_contenedor);
  const r = reacomodarPlano(
    (celdas ?? []).map((c) => ({ lote_id: Number(c.lote_id), fila: Number(c.fila), sacos: Number(c.sacos) })),
    [...porLote.values()], filas, Number(pk.sacos_por_fila),
  );
  const { error } = await supabase.rpc('plano_reemplazar', { p_packing_list_id: packingId, p_celdas: r.celdas });
  if (error) return ` El plano no se pudo reacomodar (${mensajeDeBase(error, 'error')}): revíselo.`;
  const usadas = new Set(r.celdas.map((c) => c.fila)).size;
  return r.sinLugar > 0
    ? ` Ojo: ${r.sinLugar} sacos no caben en las ${filas} filas del contenedor. Suba los sacos por fila (cubicaje) o quite pallets.`
    : ` El plano de estiba se reacomodó solo: ${usadas} de ${filas} filas.`;
}

/**
 * Guarda el plano entero de una vez.
 *
 * Se manda completo y no celda por celda a propósito: mover sacos de una fila
 * a otra son dos cambios que solo tienen sentido juntos, y guardarlos por
 * separado dejaría el plano descuadrado entre uno y otro.
 */
export async function guardarPlano(packingId: number, celdas: CeldaPlano[]): Promise<Resultado> {
  const permiso = await autorizar();
  if (permiso.error) return { ok: false, mensaje: permiso.error };

  const estado = await comprobarAbierto(packingId);
  if (estado.error) return { ok: false, mensaje: estado.error };

  const pk = estado.packing!;
  const filasMax = Number(pk.filas_contenedor);
  const cupoFila = Number(pk.sacos_por_fila);

  const supabase = await crearClienteServidor();

  /* ---- Cuántos bultos tiene cada lote según el packing ---- */
  const { data: lineas } = await supabase
    .from('packing_lineas')
    .select('lote_id, bultos, lotes(codigo_pallet)')
    .eq('packing_list_id', packingId);

  if (!lineas?.length) {
    return { ok: false, mensaje: 'El packing no tiene lotes cargados: primero hay que agregarlos.' };
  }

  const nombreLote = new Map(
    lineas.map((l) => {
      const lote = Array.isArray(l.lotes) ? l.lotes[0] : l.lotes;
      return [Number(l.lote_id), String(lote?.codigo_pallet ?? l.lote_id)];
    })
  );
  const bultosDe = new Map(lineas.map((l) => [Number(l.lote_id), Number(l.bultos)]));

  /* ---- Las cuatro comprobaciones ---- */
  const detalles: string[] = [];
  const utiles = celdas.filter((c) => c.sacos > 0);

  for (const c of utiles) {
    if (!Number.isInteger(c.sacos) || c.sacos < 0) {
      detalles.push(`Los sacos van en números enteros: llegó ${c.sacos}.`);
    }
    if (c.fila < 1 || c.fila > filasMax) {
      detalles.push(`La fila ${c.fila} no existe: el contenedor tiene ${filasMax}.`);
    }
    if (!bultosDe.has(Number(c.lote_id))) {
      detalles.push(`El lote ${c.lote_id} no está en este packing.`);
    }
  }

  // 1 · Por lote: ni más ni menos de lo que tiene
  const porLote = new Map<number, number>();
  for (const c of utiles) {
    porLote.set(Number(c.lote_id), (porLote.get(Number(c.lote_id)) ?? 0) + c.sacos);
  }
  for (const [loteId, bultos] of bultosDe) {
    const puesto = porLote.get(loteId) ?? 0;
    if (puesto > bultos) {
      detalles.push(
        `El pallet ${nombreLote.get(loteId)} tiene ${bultos} bultos y en el plano hay ${puesto} repartidos: ` +
        `sobran ${puesto - bultos}.`
      );
    } else if (puesto < bultos) {
      detalles.push(
        `Al pallet ${nombreLote.get(loteId)} le faltan ${bultos - puesto} bultos por colocar ` +
        `(${puesto} de ${bultos}).`
      );
    }
  }

  // 2 · Por fila: sin pasarse del cupo
  const porFila = new Map<number, number>();
  for (const c of utiles) {
    porFila.set(c.fila, (porFila.get(c.fila) ?? 0) + c.sacos);
  }
  for (const [fila, total] of porFila) {
    if (total > cupoFila) {
      detalles.push(`La fila ${fila} lleva ${total} sacos y solo caben ${cupoFila}.`);
    }
  }

  if (detalles.length > 0) {
    return {
      ok: false,
      mensaje: 'El plano no cuadra y no se guardó. Revise:',
      // Se limita para que el aviso siga siendo legible con un plano grande.
      detalles: detalles.slice(0, 8),
    };
  }

  /* ---- Se rehace el plano ----
     Borrar y reinsertar, en una sola transacción (plano_reemplazar, 103): si
     algo falla, queda el plano de antes y no uno vacío. */
  const { error } = await supabase.rpc('plano_reemplazar', {
    p_packing_list_id: packingId,
    p_celdas: utiles.map((c) => ({ lote_id: c.lote_id, fila: c.fila, sacos: c.sacos })),
  });
  if (error) return { ok: false, mensaje: mensajeDeBase(error, 'No se pudo guardar el plano') };

  const filasUsadas = porFila.size;
  const totalSacos = [...porFila.values()].reduce((s, n) => s + n, 0);

  await supabase.rpc('registrar_evento', {
    p_entidad: 'packing_lists',
    p_entidad_id: packingId,
    p_tipo: 'plano_editado',
    p_descripcion: `Plano de estiba de ${pk.codigo} guardado a mano: ${totalSacos} sacos en ${filasUsadas} filas`,
    p_severidad: 'info',
  }).then(() => undefined, () => undefined);

  refrescar(packingId);
  return {
    ok: true,
    mensaje: `Plano guardado: ${totalSacos} sacos repartidos en ${filasUsadas} de ${filasMax} filas.`,
  };
}

/**
 * Cubicaje (Dany, 01/12): cambiar solo los sacos por fila desde el plano,
 * cuando lo cargado no cabe en 22 × 61 pero el peso sí entra (sacos de 20 kg
 * ocupan menos). El plano se reacomoda con el cupo nuevo, en el mismo orden.
 */
export async function cambiarCupoPorFila(packingId: number, cupo: number): Promise<Resultado> {
  const permiso = await autorizar();
  if (permiso.error) return { ok: false, mensaje: permiso.error };
  const estado = await comprobarAbierto(packingId);
  if (estado.error) return { ok: false, mensaje: estado.error };
  if (!Number.isInteger(cupo) || cupo <= 0 || cupo > 500) {
    return { ok: false, mensaje: 'Los sacos por fila van en número entero, entre 1 y 500.' };
  }
  const supabase = await crearClienteServidor();
  const { error } = await supabase.from('packing_lists').update({ sacos_por_fila: cupo }).eq('id', packingId);
  if (error) return { ok: false, mensaje: mensajeDeBase(error, 'No se pudo cambiar el cupo') };
  await supabase.rpc('registrar_evento', {
    p_entidad: 'packing_lists', p_entidad_id: packingId, p_tipo: 'cupo_fila_cambiado',
    p_descripcion: `Sacos por fila de ${estado.packing!.codigo}: de ${estado.packing!.sacos_por_fila} a ${cupo}`,
    p_severidad: 'info',
  }).then(() => undefined, () => undefined);
  const plano = await reacomodar(packingId);
  refrescar(packingId);
  return { ok: true, mensaje: `Ahora van ${cupo} sacos por fila.${plano}` };
}

/** Vuelve a proponer el plano con el criterio FIFO de la base de datos. */
export async function regenerarPlano(packingId: number): Promise<Resultado> {
  const permiso = await autorizar();
  if (permiso.error) return { ok: false, mensaje: permiso.error };

  const estado = await comprobarAbierto(packingId);
  if (estado.error) return { ok: false, mensaje: estado.error };

  const supabase = await crearClienteServidor();
  const { data, error } = await supabase.rpc('generar_plano_estiba', { p_packing_list_id: packingId });

  if (error) return { ok: false, mensaje: mensajeDeBase(error, 'No se pudo regenerar') };

  refrescar(packingId);
  return {
    ok: true,
    mensaje:
      `Plano rehecho con criterio FIFO en ${data} filas: el lote más antiguo va primero, ` +
      'o sea al fondo del contenedor. Ajuste a mano lo que haga falta.',
  };
}

/* ==========================================================================
   LOS LOTES DEL PACKING
   ========================================================================== */

/**
 * Los lotes que se pueden cargar en este contenedor.
 *
 * Vienen en dos grupos y el orden importa:
 *
 *   1. Los APARTADOS para los pedidos de este embarque. Son los que hay que
 *      cargar: alguien ya decidió que esa mercadería es de ese cliente.
 *   2. El resto del stock libre, por si hay que completar.
 *
 * Los apartados no aparecían en absoluto, y era un agujero de los grandes:
 * reservar un pallet le baja el disponible a cero, y el filtro pedía
 * disponible mayor que cero. O sea que reservar volvía el pallet incargable y
 * la cadena se rompía justo entre apartar y despachar.
 *
 * DE TODOS LOS ALMACENES (Dany, 28/11)
 * Antes solo se ofrecía la bodega del embarque, y un contenedor que sale de
 * Cámara 03 se completa con pallets de Cámara 01, 02 o de Freeko. Ahora viene
 * el stock de todos los almacenes, cada pallet con el suyo, y la pantalla lo
 * filtra por familia, almacén y cámara. Cada pallet cargado guarda de qué
 * almacén sale, y el despacho lo descuenta de ahí (095).
 */
export type LoteCargable = {
  lote_id: number;
  codigo_pallet: string;
  producto: string;
  /** La familia comercial (NUCAS, ALAS FRESCAS…): el primer filtro de Dany. */
  familia: string;
  fecha_produccion: string;
  meses: number;
  bultos_disponibles: number;
  kg_disponibles: number;
  /** Para convertir bultos a kilos en la pantalla sin volver a preguntar. */
  kg_por_bulto: number;
  /** Si está apartado para un pedido de este embarque, cuál. */
  reservado_para: string | null;
  /** De dónde sale: hace falta para cargarlo y para dividirlo (12/11, 095). */
  almacen_id: number;
  /** «Santa Mónica», «Freeko»…: el filtro «Almacén». */
  operador: string;
  /** «Cámara 01»…, o vacío si el almacén no lleva cámaras. */
  camara: string;
  sku_presentacion_id: number;
  /**
   * Dany 28/11: un pallet armado en varias fechas (NU J06 26 30949 + NU J07 26
   * 30949) es uno solo en la cámara. Si lo es, aquí van sus partes —un lote
   * cada una, de la más antigua a la más nueva— y la fila suma todas.
   */
  partes?: LoteCargable[];
  /** Si lleva lo apartado y además lo libre del mismo pallet: los kilos apartados (Dany, 28/11). */
  kg_apartado?: number;
  /**
   * Dany 30/11 («no me permite agregar pallets»): el pallet está apartado para
   * un pedido de OTRO embarque. Se ofrece igual —en el muelle manda lo que se
   * cargó—; al cargarlo, ese apartado pasa a este embarque. Aquí va para quién
   * estaba y cuántos kilos.
   */
  apartado_otro?: string;
  kg_otro?: number;
};

export type Cargables = {
  lotes: LoteCargable[];
  /** Las familias de los pedidos del embarque: la lista arranca filtrada por ellas. */
  familiasDelEmbarque: string[];
  /** La bodega del embarque, para avisar cuando un pallet sale de otra. */
  almacenEmbarque: number;
  /** Las bodegas del mismo lugar que la del embarque (Santa Mónica = sus tres cámaras): se cargan directo. */
  bodegasEmbarque: number[];
  /** Con la 095, se carga de cualquier almacén; sin ella, solo de la bodega del embarque. */
  variosAlmacenes: boolean;
};

type InfoProducto = { texto: string; kgBulto: number; familia: string };

export async function lotesCargables(packingId: number): Promise<Cargables> {
  const supabase = await crearClienteServidor();
  const vacio: Cargables = { lotes: [], familiasDelEmbarque: [], almacenEmbarque: 0, bodegasEmbarque: [], variosAlmacenes: false };

  const { data: pk } = await supabase
    .from('packing_lists').select('embarque_id, embarques(almacen_id)').eq('id', packingId).maybeSingle();
  if (!pk) return vacio;

  const emb = Array.isArray(pk.embarques) ? pk.embarques[0] : pk.embarques;
  const almacenEmbarque = Number(emb?.almacen_id);

  // Los que ya están en este packing no se vuelven a ofrecer (pallet + almacén).
  const variosAlmacenes = await packingVariosAlmacenes();
  const { data: puestosData } = variosAlmacenes
    ? await supabase.from('packing_lineas').select('lote_id, almacen_id').eq('packing_list_id', packingId)
    : await supabase.from('packing_lineas').select('lote_id').eq('packing_list_id', packingId);
  const clave = (lote: number, almacen: number) => `${lote}@${almacen}`;
  const puestos = new Set((puestosData ?? []).map((x) =>
    clave(Number(x.lote_id), Number('almacen_id' in x ? x.almacen_id : almacenEmbarque))));
  /* Un pallet no entra dos veces al mismo packing (aunque tenga saldo en dos almacenes). */
  const lotesPuestos = new Set((puestosData ?? []).map((x) => Number(x.lote_id)));

  const { data: almacenes } = await supabase.from('almacenes').select('id, nombre, operador');
  const { data: camaras } = await supabase.from('camaras').select('id, nombre');
  const almacenDe = new Map((almacenes ?? []).map((a) => [Number(a.id), a]));
  const camaraDe = new Map((camaras ?? []).map((c) => [Number(c.id), String(c.nombre)]));
  const dondeEsta = (almacenId: number, camaraId: number | null) => {
    const a = almacenDe.get(almacenId);
    const nombre = String(a?.nombre ?? '');
    return {
      operador: String(a?.operador || nombre.split('·')[0]).trim() || '—',
      camara: (camaraId ? camaraDe.get(camaraId) : null) ?? (nombre.includes('·') ? nombre.split('·')[1].trim() : ''),
    };
  };

  /* ---- 1 · Lo APARTADO para los pedidos de este embarque ----
     Es lo que de verdad hay que cargar. Se busca por las reservas, no por el
     disponible: un pallet reservado tiene disponible cero, que es
     precisamente lo que lo hacía invisible aquí. */
  const { data: pedidosDelEmbarque } = await supabase
    .from('embarque_pedidos').select('pedido_id').eq('embarque_id', pk.embarque_id);
  const idsPedidos = (pedidosDelEmbarque ?? []).map((x) => Number(x.pedido_id));

  const { data: apartados } = idsPedidos.length
    ? await supabase
        .from('reservas')
        .select('lote_id, almacen_id, bultos, peso_neto_kg, lotes(codigo_pallet, fecha_produccion, sku_presentacion_id), pedido_lineas!inner(pedido_id, pedidos(numero_proforma, clientes(razon_social)))')
        .in('estado', ['activa', 'en_preparacion'])
        .in('pedido_lineas.pedido_id', idsPedidos)
    : { data: [] };

  /* Las familias de lo que pidió el cliente: con eso arranca filtrada la lista. */
  const { data: lineasPedido } = idsPedidos.length
    ? await supabase.from('pedido_lineas').select('sku_presentaciones(skus(clasificacion_comercial))').in('pedido_id', idsPedidos)
    : { data: [] };
  const familiasDelEmbarque = [...new Set((lineasPedido ?? []).map((l) => {
    const sp = Array.isArray(l.sku_presentaciones) ? l.sku_presentaciones[0] : l.sku_presentaciones;
    const sku = Array.isArray(sp?.skus) ? sp?.skus[0] : sp?.skus;
    return String(sku?.clasificacion_comercial ?? '').trim();
  }).filter(Boolean))].sort();

  /*
   * Los pallets «Solo mercado nacional» (061) solo se ofrecen si el embarque
   * lleva algún pedido de mercado nacional; la base impide además cargarlos
   * en una línea de exportación.
   */
  const { data: tipos } = idsPedidos.length
    ? await supabase.from('pedidos').select('tipo_despacho').in('id', idsPedidos)
    : { data: [] as { tipo_despacho: string }[] };
  const llevaNacional = (tipos ?? []).some((t) => t.tipo_despacho === 'mercado_nacional');

  /* Todo el stock con disponible, de todos los almacenes, sin el tope de
     120 filas de antes: con varios almacenes se quedaba corto. */
  const stock = await traerTodo<{
    lote_id: number; almacen_id: number; camara_id: number | null; codigo_pallet: string;
    fecha_produccion: string; meses_almacenado: number; disponible_kg: number; bloqueado_kg: number;
    sku_presentacion_id: number;
  }>((d, h) => {
    let q = supabase
      .from('v_stock_lote')
      .select('lote_id, almacen_id, camara_id, codigo_pallet, fecha_produccion, meses_almacenado, disponible_kg, bloqueado_kg, sku_presentacion_id')
      .gt('disponible_kg', 0);
    if (!llevaNacional) q = q.eq('solo_nacional_kg', 0);
    return q.order('fecha_produccion', { ascending: true }).order('lote_id').order('almacen_id').range(d, h);
  });

  /* Los productos: los del stock y los de lo apartado, que pueden no estar en él. */
  const ids = [...new Set([
    ...stock.map((s) => Number(s.sku_presentacion_id)),
    ...(apartados ?? []).map((r) => {
      const lote = Array.isArray(r.lotes) ? r.lotes[0] : r.lotes;
      return Number(lote?.sku_presentacion_id);
    }),
  ].filter(Boolean))];

  const desc = new Map<number, InfoProducto>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data: productos } = await supabase
      .from('sku_presentaciones')
      .select('id, skus(codigo, corte, clasificacion_comercial, especies(nombre)), presentaciones(descripcion, peso_bulto_kg)')
      .in('id', ids.slice(i, i + 200));
    for (const p of productos ?? []) {
      const sku = Array.isArray(p.skus) ? p.skus[0] : p.skus;
      const esp = Array.isArray(sku?.especies) ? sku.especies[0] : sku?.especies;
      const pres = Array.isArray(p.presentaciones) ? p.presentaciones[0] : p.presentaciones;
      desc.set(p.id as number, {
        texto: `${sku?.codigo ?? ''} · ${esp?.nombre ?? ''} · ${sku?.corte ?? ''} · ${pres?.descripcion ?? ''}`,
        kgBulto: Number(pres?.peso_bulto_kg ?? 0) || 1,
        familia: String(sku?.clasificacion_comercial ?? '').trim(),
      });
    }
  }

  /* La cámara de cada pallet, que la reserva no trae. */
  const camaraDeExistencia = new Map(stock.map((s) => [clave(s.lote_id, s.almacen_id), s.camara_id]));

  /* Un mismo pallet puede tener varias reservas del embarque: se suman. */
  const porLote = new Map<string, LoteCargable>();
  for (const r of apartados ?? []) {
    const lote = Array.isArray(r.lotes) ? r.lotes[0] : r.lotes;
    const pl = Array.isArray(r.pedido_lineas) ? r.pedido_lineas[0] : r.pedido_lineas;
    const ped = Array.isArray(pl?.pedidos) ? pl.pedidos[0] : pl?.pedidos;
    const cli = Array.isArray(ped?.clientes) ? ped.clientes[0] : ped?.clientes;
    const loteId = Number(r.lote_id);
    const almacenId = Number(r.almacen_id);
    const k = clave(loteId, almacenId);
    if (puestos.has(k) || lotesPuestos.has(loteId)) continue;

    const info = desc.get(Number(lote?.sku_presentacion_id));
    const previo = porLote.get(k);
    if (previo) {
      previo.bultos_disponibles += Number(r.bultos ?? 0);
      previo.kg_disponibles += Number(r.peso_neto_kg ?? 0);
    } else {
      porLote.set(k, {
        lote_id: loteId,
        codigo_pallet: String(lote?.codigo_pallet ?? loteId),
        producto: info?.texto ?? '—',
        familia: info?.familia ?? '',
        fecha_produccion: String(lote?.fecha_produccion ?? ''),
        meses: 0,
        bultos_disponibles: Number(r.bultos ?? 0),
        kg_disponibles: Number(r.peso_neto_kg ?? 0),
        kg_por_bulto: info?.kgBulto ?? 1,
        reservado_para: `${ped?.numero_proforma ?? '—'} · ${cli?.razon_social ?? ''}`.trim(),
        almacen_id: almacenId,
        ...dondeEsta(almacenId, camaraDeExistencia.get(k) ?? null),
        sku_presentacion_id: Number(lote?.sku_presentacion_id),
      });
    }
  }

  const apartadosLista = [...porLote.values()];
  /* Dany 28/11 («aquí solo salen 14»): un pallet con una parte apartada para
     este embarque y el resto libre se carga ENTERO. Lo libre del mismo pallet
     se suma a la fila de lo apartado; antes no salía en ninguna lista. */
  for (const a of apartadosLista) {
    const libre = stock.find((s) => Number(s.lote_id) === a.lote_id && Number(s.almacen_id) === a.almacen_id && Number(s.bloqueado_kg) === 0);
    const kgLibre = Number(libre?.disponible_kg ?? 0);
    const bLibre = Math.floor(kgLibre / a.kg_por_bulto + 1e-6);
    if (bLibre > 0) {
      a.kg_apartado = a.kg_disponibles;
      a.bultos_disponibles += bLibre;
      a.kg_disponibles += kgLibre;
    }
  }
  const yaApartado = new Set(apartadosLista.map((l) => l.lote_id));

  /* ---- 2 · Lo apartado para pedidos de OTROS embarques (Dany, 30/11) ----
     NU I17 26 28013 estaba apartado para SM26-389 y no salía en ninguna
     lista: el buscador decía «ningún pallet libre» y Dany no podía cargar lo
     que ya estaba en el contenedor. Ahora se ofrece, diciendo para quién está. */
  const ajenas = await traerTodo<{
    lote_id: number; almacen_id: number; bultos: number; peso_neto_kg: number;
    pedido_lineas: { pedido_id: number; pedidos: { numero_proforma: string | null }[] }[];
  }>((d, h) => {
    let q = supabase
      .from('reservas')
      .select('lote_id, almacen_id, bultos, peso_neto_kg, pedido_lineas!inner(pedido_id, pedidos(numero_proforma))')
      .in('estado', ['activa', 'en_preparacion']);
    if (idsPedidos.length) q = q.not('pedido_lineas.pedido_id', 'in', `(${idsPedidos.join(',')})`);
    return q.order('id').range(d, h);
  });
  const otros = new Map<string, { kg: number; para: Set<string> }>();
  for (const r of ajenas) {
    const k = clave(Number(r.lote_id), Number(r.almacen_id));
    const pl = Array.isArray(r.pedido_lineas) ? r.pedido_lineas[0] : r.pedido_lineas;
    const ped = Array.isArray(pl?.pedidos) ? pl?.pedidos[0] : pl?.pedidos;
    const o = otros.get(k) ?? { kg: 0, para: new Set<string>() };
    o.kg += Number(r.peso_neto_kg ?? 0);
    o.para.add(String(ped?.numero_proforma ?? 'otro pedido'));
    otros.set(k, o);
  }
  /* Su existencia: la consulta del stock solo trae lo que tiene disponible. */
  const lotesOtros = [...new Set([...otros.keys()].map((k) => Number(k.split('@')[0])))]
    .filter((id) => !lotesPuestos.has(id) && !yaApartado.has(id));
  const existOtros: typeof stock = [];
  for (let i = 0; i < lotesOtros.length; i += 200) {
    let q = supabase
      .from('v_stock_lote')
      .select('lote_id, almacen_id, camara_id, codigo_pallet, fecha_produccion, meses_almacenado, disponible_kg, bloqueado_kg, sku_presentacion_id')
      .in('lote_id', lotesOtros.slice(i, i + 200));
    if (!llevaNacional) q = q.eq('solo_nacional_kg', 0);
    const { data } = await q;
    existOtros.push(...((data ?? []) as typeof stock));
  }
  const faltan = [...new Set(existOtros.map((s) => Number(s.sku_presentacion_id)))].filter((id) => !desc.has(id));
  for (let i = 0; i < faltan.length; i += 200) {
    const { data: productos } = await supabase
      .from('sku_presentaciones')
      .select('id, skus(codigo, corte, clasificacion_comercial, especies(nombre)), presentaciones(descripcion, peso_bulto_kg)')
      .in('id', faltan.slice(i, i + 200));
    for (const p of productos ?? []) {
      const sku = Array.isArray(p.skus) ? p.skus[0] : p.skus;
      const esp = Array.isArray(sku?.especies) ? sku.especies[0] : sku?.especies;
      const pres = Array.isArray(p.presentaciones) ? p.presentaciones[0] : p.presentaciones;
      desc.set(p.id as number, {
        texto: `${sku?.codigo ?? ''} · ${esp?.nombre ?? ''} · ${sku?.corte ?? ''} · ${pres?.descripcion ?? ''}`,
        kgBulto: Number(pres?.peso_bulto_kg ?? 0) || 1,
        familia: String(sku?.clasificacion_comercial ?? '').trim(),
      });
    }
  }
  const existenciaOtro = new Map(existOtros.map((s) => [clave(s.lote_id, s.almacen_id), s]));

  /* ---- 3 · El resto del stock libre ---- */
  const libres = stock
    .filter((s) =>
      !lotesPuestos.has(Number(s.lote_id)) &&
      !yaApartado.has(Number(s.lote_id)) &&
      Number(s.bloqueado_kg) === 0)
    .map((s): LoteCargable => {
      const info = desc.get(Number(s.sku_presentacion_id));
      const kg = Number(s.disponible_kg);
      return {
        lote_id: Number(s.lote_id),
        codigo_pallet: String(s.codigo_pallet),
        producto: info?.texto ?? '—',
        familia: info?.familia ?? '',
        fecha_produccion: String(s.fecha_produccion),
        meses: Number(s.meses_almacenado ?? 0),
        // Los bultos que se pueden cargar salen del peso disponible, no del
        // físico: parte del pallet puede estar apartada para otro pedido.
        bultos_disponibles: Math.floor(kg / (info?.kgBulto ?? 1)),
        kg_disponibles: kg,
        kg_por_bulto: info?.kgBulto ?? 1,
        reservado_para: null,
        almacen_id: Number(s.almacen_id),
        ...dondeEsta(Number(s.almacen_id), s.camara_id),
        sku_presentacion_id: Number(s.sku_presentacion_id),
      };
    })
    .filter((l) => l.bultos_disponibles > 0);

  /* Lo apartado para otro pedido se suma a la fila de lo libre del mismo
     pallet (se carga entero), o va en una fila suya si no tiene nada libre. */
  const libresPorClave = new Map(libres.map((l) => [clave(l.lote_id, l.almacen_id), l]));
  for (const [k, o] of otros) {
    const s = existenciaOtro.get(k);
    if (!s || Number(s.bloqueado_kg) > 0) continue;
    if (lotesPuestos.has(Number(s.lote_id)) || yaApartado.has(Number(s.lote_id))) continue;
    const info = desc.get(Number(s.sku_presentacion_id));
    const kgB = info?.kgBulto ?? 1;
    const para = [...o.para].join(', ');
    const previo = libresPorClave.get(k);
    if (previo) {
      previo.bultos_disponibles += Math.floor(o.kg / kgB + 1e-6);
      previo.kg_disponibles += o.kg;
      previo.apartado_otro = para;
      previo.kg_otro = o.kg;
      continue;
    }
    const nueva: LoteCargable = {
      lote_id: Number(s.lote_id),
      codigo_pallet: String(s.codigo_pallet),
      producto: info?.texto ?? '—',
      familia: info?.familia ?? '',
      fecha_produccion: String(s.fecha_produccion),
      meses: Number(s.meses_almacenado ?? 0),
      bultos_disponibles: Math.floor(o.kg / kgB + 1e-6),
      kg_disponibles: o.kg,
      kg_por_bulto: kgB,
      reservado_para: null,
      almacen_id: Number(s.almacen_id),
      ...dondeEsta(Number(s.almacen_id), s.camara_id),
      sku_presentacion_id: Number(s.sku_presentacion_id),
      apartado_otro: para,
      kg_otro: o.kg,
    };
    if (nueva.bultos_disponibles > 0) libres.push(nueva);
  }
  //  Del más antiguo al más nuevo, como siempre.
  libres.sort((a, b) => a.fecha_produccion.localeCompare(b.fecha_produccion) || a.lote_id - b.lote_id || a.almacen_id - b.almacen_id);

  const bodegasEmbarque = (await cargarSalidas(supabase)).grupo(almacenEmbarque);
  return { lotes: juntarPartes([...apartadosLista, ...libres]), familiasDelEmbarque, almacenEmbarque, bodegasEmbarque, variosAlmacenes };
}

/**
 * Las partes de un mismo pallet (mismo número, producto y almacén; ver
 * numeroDePallet) se ofrecen como UNA fila: bultos y kilos suman, el código
 * y la fecha son los de la parte más antigua, y los meses también (no se
 * esconde la edad de lo más viejo). Si una parte está apartada para este
 * embarque, el pallet entero va como apartado.
 */
function juntarPartes(lista: LoteCargable[]): LoteCargable[] {
  const grupos = new Map<string, LoteCargable[]>();
  const salida: (LoteCargable | LoteCargable[])[] = [];
  for (const l of lista) {
    const n = numeroDePallet(l.codigo_pallet);
    if (!n) { salida.push(l); continue; }
    //  Lo apartado para este embarque y lo libre del mismo pallet van juntos: el pallet se carga entero.
    const k = `${n}|${l.sku_presentacion_id}|${l.almacen_id}`;
    const g = grupos.get(k);
    if (g) { g.push(l); continue; }
    //  El grupo ocupa el sitio de su primera parte: el orden de la lista se respeta.
    const nuevo = [l];
    grupos.set(k, nuevo);
    salida.push(nuevo);
  }
  return salida.map((x): LoteCargable => {
    if (!Array.isArray(x)) return x;
    if (x.length === 1) return x[0];
    const partes = [...x].sort((a, b) => a.fecha_produccion.localeCompare(b.fecha_produccion) || a.lote_id - b.lote_id);
    const apartado = partes.filter((p) => p.reservado_para);
    const otro = partes.filter((p) => p.apartado_otro);
    return {
      ...partes[0],
      //  Si alguna parte está apartada para este embarque, el pallet va en «Apartado».
      reservado_para: apartado[0]?.reservado_para ?? null,
      kg_apartado: apartado.length ? apartado.reduce((s, p) => s + (p.kg_apartado ?? p.kg_disponibles), 0) : undefined,
      apartado_otro: otro.length ? [...new Set(otro.flatMap((p) => p.apartado_otro!.split(', ')))].join(', ') : undefined,
      kg_otro: otro.length ? otro.reduce((s, p) => s + (p.kg_otro ?? 0), 0) : undefined,
      meses: Math.max(...partes.map((p) => p.meses)),
      bultos_disponibles: partes.reduce((s, p) => s + p.bultos_disponibles, 0),
      kg_disponibles: partes.reduce((s, p) => s + p.kg_disponibles, 0),
      partes,
    };
  });
}

export async function agregarLoteAlPacking(
  packingId: number,
  loteId: number,
  bultos: number,
  kg: number,
  /** De qué almacén sale (095). Sin él, de la bodega del embarque. */
  almacenId?: number
): Promise<Resultado> {
  const permiso = await autorizar();
  if (permiso.error) return { ok: false, mensaje: permiso.error };

  const estado = await comprobarAbierto(packingId);
  if (estado.error) return { ok: false, mensaje: estado.error };

  if (!(bultos > 0)) return { ok: false, mensaje: 'Indique cuántos bultos se cargan.' };
  if (!(kg > 0)) return { ok: false, mensaje: 'Indique el peso que se carga.' };

  const supabase = await crearClienteServidor();

  const { data: lote } = await supabase
    .from('lotes').select('codigo_pallet').eq('id', loteId).maybeSingle();

  /*
   * Un pallet bloqueado por Calidad no sube al contenedor (075): no podría
   * salir. Lo apartado para el pedido se ofrece aunque esté bloqueado —la
   * reserva sigue siendo del cliente—, así que el control va aquí.
   */
  const { data: bloqueo } = await supabase.rpc('lote_bloqueo_texto', { p_lote_id: loteId });
  if (bloqueo) {
    return {
      ok: false,
      mensaje: `El pallet ${lote?.codigo_pallet ?? loteId} está bloqueado por Calidad (${bloqueo}): no se carga hasta que Calidad lo libere.`,
    };
  }

  /*
   * ¿Para qué proforma va este pallet? Si está apartado para un pedido de
   * este embarque, se guarda esa línea: es lo que después dice el despacho
   * (y el reporte de carga) pallet por pallet. Si es stock libre, va sin línea.
   */
  const { data: pk } = await supabase.from('packing_lists').select('embarque_id, embarques(almacen_id)').eq('id', packingId).maybeSingle();
  const almacenEmb = Number((Array.isArray(pk?.embarques) ? pk?.embarques[0] : pk?.embarques)?.almacen_id);
  const almacen = almacenId || almacenEmb;
  const variosAlmacenes = await packingVariosAlmacenes();
  //  Otra cámara de Santa Mónica no es otra bodega (Dany, 28/11): al despachar pasa a la del embarque.
  if (!variosAlmacenes && !(await cargarSalidas(supabase)).mismoLugar(almacen, almacenEmb)) {
    const { data: a } = await supabase.from('almacenes').select('id, nombre').in('id', [almacen, almacenEmb]);
    const nombre = (id: number) => a?.find((x) => Number(x.id) === id)?.nombre ?? 'otra bodega';
    return {
      ok: false,
      mensaje: `El pallet ${lote?.codigo_pallet ?? loteId} está en ${nombre(almacen)} y el embarque sale de ${nombre(almacenEmb)}: ` +
        'trasládelo primero (Almacenes › Traslados) y después cárguelo.',
    };
  }

  /* Con pallets de varios almacenes, que de verdad esté donde se dice. */
  const { data: ex } = await supabase.from('existencias')
    .select('bultos, almacenes(nombre)').eq('lote_id', loteId).eq('almacen_id', almacen).maybeSingle();
  if (!ex || Number(ex.bultos) < Math.round(bultos)) {
    const alm = Array.isArray(ex?.almacenes) ? ex?.almacenes[0] : ex?.almacenes;
    return {
      ok: false,
      mensaje: `El pallet ${lote?.codigo_pallet ?? loteId} tiene ${Number(ex?.bultos ?? 0)} bultos en ${alm?.nombre ?? 'ese almacén'}: no se pueden cargar ${Math.round(bultos)}. Recargue la lista.`,
    };
  }
  const { data: delEmbarque } = await supabase.from('embarque_pedidos').select('pedido_id').eq('embarque_id', Number(pk?.embarque_id));
  const pedidosEmbarque = (delEmbarque ?? []).map((x) => Number(x.pedido_id));
  const { data: apartadas } = pedidosEmbarque.length
    ? await supabase.from('reservas')
        .select('pedido_linea_id, peso_neto_kg, pedido_lineas!inner(pedido_id)')
        .eq('lote_id', loteId).eq('almacen_id', almacen).in('estado', ['activa', 'en_preparacion'])
        .in('pedido_lineas.pedido_id', pedidosEmbarque)
        .order('peso_neto_kg', { ascending: false })
    : { data: [] };
  let pedidoLineaId = apartadas?.[0]?.pedido_linea_id ? Number(apartadas[0].pedido_linea_id) : null;

  /*
   * ¿Hace falta tomar lo apartado para OTRO pedido? (Dany, 30/11) Lo que se
   * carga pasa de lo libre más lo apartado para este embarque: esa diferencia
   * sale de las reservas ajenas y pasa a este embarque.
   */
  const { data: st } = await supabase.from('v_stock_lote')
    .select('disponible_kg, sku_presentacion_id').eq('lote_id', loteId).eq('almacen_id', almacen).maybeSingle();
  const kgPropio = (apartadas ?? []).reduce((s, r) => s + Number(r.peso_neto_kg ?? 0), 0);
  const kgAjeno = Math.round((kg - Number(st?.disponible_kg ?? 0) - kgPropio) * 1000) / 1000;
  let ajenas: ReservaAjena[] = [];
  let lineaDestino: number | null = null;
  if (kgAjeno > 0.5) {
    const { data: rs } = await supabase.from('reservas')
      .select('id, pedido_linea_id, bultos, peso_neto_kg, vence_el, pedido_lineas!inner(pedido_id, pedidos(numero_proforma))')
      .eq('lote_id', loteId).eq('almacen_id', almacen).in('estado', ['activa', 'en_preparacion'])
      .order('id');
    ajenas = (rs ?? []).filter((r) => {
      const pl = Array.isArray(r.pedido_lineas) ? r.pedido_lineas[0] : r.pedido_lineas;
      return !pedidosEmbarque.includes(Number(pl?.pedido_id));
    }).map((r) => {
      const pl = Array.isArray(r.pedido_lineas) ? r.pedido_lineas[0] : r.pedido_lineas;
      const ped = Array.isArray(pl?.pedidos) ? pl?.pedidos[0] : pl?.pedidos;
      return {
        id: Number(r.id), pedido_linea_id: Number(r.pedido_linea_id), bultos: Number(r.bultos),
        kg: Number(r.peso_neto_kg), vence_el: r.vence_el as string | null,
        proforma: String(ped?.numero_proforma ?? 'otro pedido'),
      };
    });
    const proformas = [...new Set(ajenas.map((r) => r.proforma))].join(', ');
    if (ajenas.reduce((s, r) => s + r.kg, 0) < kgAjeno - 0.5) {
      return {
        ok: false,
        mensaje: `El pallet ${lote?.codigo_pallet ?? loteId} ya no tiene ${Math.round(bultos)} bultos para cargar: parte está bloqueada o en otro contenedor. Recargue la lista.`,
      };
    }
    if (!ROLES_LIBERAN_CUALQUIER_RESERVA.includes(permiso.usuario!.rol)) {
      return {
        ok: false,
        mensaje: `El pallet ${lote?.codigo_pallet ?? loteId} está apartado para ${proformas}. Para cargarlo aquí, ` +
          `ese apartado tiene que pasar a este embarque, y eso lo hacen ${listaDeRoles(ROLES_LIBERAN_CUALQUIER_RESERVA)}.`,
      };
    }
    //  La línea de este embarque con el mismo producto: a ella pasa lo apartado.
    const { data: lineas } = await supabase.from('pedido_lineas')
      .select('id').in('pedido_id', pedidosEmbarque).eq('sku_presentacion_id', Number(st?.sku_presentacion_id)).order('id').limit(1);
    lineaDestino = lineas?.[0]?.id ? Number(lineas[0].id) : null;
    pedidoLineaId = pedidoLineaId ?? lineaDestino;
  }

  const { error } = await supabase.from('packing_lineas').insert({
    packing_list_id: packingId,
    lote_id: loteId,
    ...(variosAlmacenes ? { almacen_id: almacen } : {}),
    pedido_linea_id: pedidoLineaId,
    bultos: Math.round(bultos),
    peso_neto_kg: kg,
  });

  if (error) {
    if (error.code === '23505') {
      return { ok: false, mensaje: `El pallet ${lote?.codigo_pallet} ya está en este packing.` };
    }
    return { ok: false, mensaje: mensajeDeBase(error, 'No se pudo agregar') };
  }

  let pasado = '';
  if (ajenas.length) {
    const r = await pasarApartadoAjeno(packingId, loteId, almacen, kgAjeno, ajenas, lineaDestino, permiso.usuario!.id);
    if (!r.ok) {
      //  Sin mover el apartado no se carga: el pallet seguiría siendo de otro cliente.
      await supabase.from('packing_lineas').delete().eq('packing_list_id', packingId).eq('lote_id', loteId);
      return { ok: false, mensaje: `No se pudo cargar ${lote?.codigo_pallet ?? loteId}: ${r.mensaje}` };
    }
    pasado = ' ' + r.mensaje;
  }

  //  Dany (01/12): el pallet entra solo en el plano, a continuación de lo cargado.
  const plano = await reacomodar(packingId);

  refrescar(packingId);
  revalidatePath('/almacenes/reservas');
  return {
    ok: true,
    mensaje: `Pallet ${lote?.codigo_pallet} agregado con ${bultos} bultos.${pasado}${plano}`,
  };
}

type ReservaAjena = {
  id: number; pedido_linea_id: number; bultos: number; kg: number; vence_el: string | null; proforma: string;
};

/** La marca que deja en la reserva: con ella «Quitar» la devuelve a su pedido. */
const marcaPacking = (packingId: number) => `[packing ${packingId}]`;

/**
 * Lo apartado para otro pedido pasa a este embarque (Dany, 30/11).
 *
 * En el muelle manda lo que se cargó: si el pallet ya está en el contenedor,
 * el apartado de otro pedido no puede seguir encima de él (al despachar se
 * quedaría apartando kilos que ya salieron). La reserva ajena se libera —la
 * parte que se carga— con el motivo, y si este embarque tiene una línea del
 * mismo producto, se aparta para ella con «reasignada desde». A ese otro
 * pedido le falta ahora esa cantidad: Comercial lo ve y vuelve a apartar.
 */
async function pasarApartadoAjeno(
  packingId: number, loteId: number, almacenId: number, kg: number,
  ajenas: ReservaAjena[], lineaDestino: number | null, usuarioId: string
): Promise<Resultado> {
  const supabase = await crearClienteServidor();
  const { data: pk } = await supabase.from('packing_lists').select('codigo').eq('id', packingId).maybeSingle();
  const marca = marcaPacking(packingId);
  const ahora = new Date().toISOString();
  let resta = kg;
  const de: string[] = [];
  for (const r of ajenas) {
    if (resta <= 0.0005) break;
    const n = Math.min(r.kg, resta);
    const motivo = `Cargado en el contenedor ${pk?.codigo ?? packingId} ${marca}: el apartado de ${r.proforma} pasa a ese embarque.`;
    let liberadaId = r.id;
    let b = r.bultos;
    if (n >= r.kg - 0.0005) {
      const { error } = await supabase.from('reservas')
        .update({ estado: 'liberada', liberado_por: usuarioId, liberado_en: ahora, motivo_liberacion: motivo })
        .eq('id', r.id);
      if (error) return { ok: false, mensaje: mensajeDeBase(error, 'no se pudo soltar el apartado del otro pedido') };
    } else {
      b = Math.max(1, Math.min(r.bultos - 1, Math.round(r.bultos * n / r.kg)));
      const { error } = await supabase.from('reservas')
        .update({ peso_neto_kg: Math.round((r.kg - n) * 1000) / 1000, bultos: r.bultos - b }).eq('id', r.id);
      if (error) return { ok: false, mensaje: mensajeDeBase(error, 'no se pudo soltar el apartado del otro pedido') };
      const { data: parte, error: e2 } = await supabase.from('reservas').insert({
        pedido_linea_id: r.pedido_linea_id, lote_id: loteId, almacen_id: almacenId, bultos: b, peso_neto_kg: n,
        estado: 'liberada', vence_el: r.vence_el, creado_por: usuarioId,
        liberado_por: usuarioId, liberado_en: ahora, motivo_liberacion: motivo,
        observaciones: `Parte de la reserva ${r.id} ${marca}`,
      }).select('id').single();
      if (e2 || !parte) return { ok: false, mensaje: mensajeDeBase(e2, 'no se pudo soltar el apartado del otro pedido') };
      liberadaId = Number(parte.id);
    }
    if (lineaDestino) {
      const { error } = await supabase.from('reservas').insert({
        pedido_linea_id: lineaDestino, lote_id: loteId, almacen_id: almacenId, bultos: b, peso_neto_kg: n,
        estado: 'activa', vence_el: r.vence_el, creado_por: usuarioId, reasignada_desde: liberadaId,
        observaciones: `Venía de ${r.proforma}: cargado en el contenedor ${pk?.codigo ?? packingId} ${marca}`,
      });
      if (error) return { ok: false, mensaje: mensajeDeBase(error, 'no se pudo apartar para este embarque') };
    }
    de.push(r.proforma);
    resta -= n;
  }
  await supabase.rpc('registrar_evento', {
    p_entidad: 'packing_lists', p_entidad_id: packingId, p_tipo: 'apartado_reasignado',
    p_descripcion: `${Math.round(kg).toLocaleString('es-PE')} kg del lote ${loteId} apartados para ${[...new Set(de)].join(', ')} pasaron a ${pk?.codigo ?? packingId} al cargarlos`,
    p_severidad: 'advertencia',
  }).then(() => undefined, () => undefined);
  return {
    ok: true,
    mensaje: `Estaba apartado para ${[...new Set(de)].join(', ')}: ese apartado pasó a este embarque (a ese pedido le falta ahora esa cantidad; avise a Comercial).`,
  };
}

/** «Quitar» deshace lo de arriba: el apartado vuelve a su pedido. */
async function devolverApartadoAjeno(packingId: number, loteId: number) {
  const supabase = await crearClienteServidor();
  const marca = `%${marcaPacking(packingId)}%`;
  await supabase.from('reservas').delete()
    .eq('lote_id', loteId).in('estado', ['activa', 'en_preparacion']).not('reasignada_desde', 'is', null)
    .like('observaciones', marca);
  const { data: sueltas } = await supabase.from('reservas')
    .select('id').eq('lote_id', loteId).eq('estado', 'liberada').like('motivo_liberacion', marca);
  for (const s of sueltas ?? []) {
    await supabase.from('reservas')
      .update({ estado: 'activa', liberado_por: null, liberado_en: null, motivo_liberacion: null }).eq('id', s.id);
  }
}

export async function quitarLoteDelPacking(packingId: number, loteId: number): Promise<Resultado> {
  return quitarLotesDelPacking(packingId, [loteId]);
}

/**
 * Quita varios pallets de una vez (Dany, 05/12: «que pueda seleccionar para
 * quitar varios de uno solo»). Se borran juntos y el plano se reacomoda una
 * sola vez al final, no pallet por pallet.
 */
export async function quitarLotesDelPacking(
  packingId: number, loteIds: number[], pallets?: number
): Promise<Resultado> {
  const permiso = await autorizar();
  if (permiso.error) return { ok: false, mensaje: permiso.error };

  const ids = [...new Set(loteIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length === 0) return { ok: false, mensaje: 'No marcó ningún pallet para quitar.' };

  const estado = await comprobarAbierto(packingId);
  if (estado.error) return { ok: false, mensaje: estado.error };

  const supabase = await crearClienteServidor();

  const { error } = await supabase
    .from('packing_lineas').delete().eq('packing_list_id', packingId).in('lote_id', ids);

  if (error) return { ok: false, mensaje: mensajeDeBase(error, 'No se pudo quitar') };
  for (const loteId of ids) await devolverApartadoAjeno(packingId, loteId);

  // Sale también del plano, y lo que iba detrás avanza a ocupar su hueco (Dany, 01/12).
  const plano = await reacomodar(packingId);

  refrescar(packingId);
  //  Un pallet armado en varias fechas son varios lotes: se cuenta como uno.
  const n = pallets ?? ids.length;
  return { ok: true, mensaje: `${n === 1 ? 'Pallet quitado' : `${n} pallets quitados`} del packing.${plano}` };
}

/* ==========================================================================
   LOS DATOS DEL EMBARQUE EN EL PACKING
   ========================================================================== */

export type DatosPacking = {
  contenedor: string | null;
  precinto: string | null;
  guia_remision: string | null;
  dam: string | null;
  supervisor_id: string | null;
  turno: 'dia' | 'noche';
  fecha_carga: string | null;
  hora_inicio: string | null;
  hora_fin: string | null;
  filas_contenedor: number;
  sacos_por_fila: number;
  /** Cubicaje (103): peso neto máximo del contenedor. */
  tope_kg?: number;
  observaciones: string | null;
};

export async function guardarDatosPacking(packingId: number, d: DatosPacking): Promise<Resultado> {
  const permiso = await autorizar();
  if (permiso.error) return { ok: false, mensaje: permiso.error };

  const estado = await comprobarAbierto(packingId);
  if (estado.error) return { ok: false, mensaje: estado.error };

  if (!(d.filas_contenedor > 0) || !(d.sacos_por_fila > 0)) {
    return { ok: false, mensaje: 'Las filas y los sacos por fila tienen que ser mayores que cero.' };
  }

  if (d.tope_kg !== undefined && !(d.tope_kg > 0)) {
    return { ok: false, mensaje: 'El tope de peso del contenedor tiene que ser mayor que cero.' };
  }

  /*
   * Dany (01/12): cambiar filas o sacos por fila ya no choca con el plano
   * hecho: se guarda y el plano se reacomoda con el contenedor nuevo, en el
   * mismo orden. Si no cabe, se dice cuántos sacos quedan sin lugar.
   */
  const supabase = await crearClienteServidor();
  const pkAntes = estado.packing!;
  const cambiaContenedor = Number(pkAntes.filas_contenedor) !== d.filas_contenedor ||
    Number(pkAntes.sacos_por_fila) !== d.sacos_por_fila;

  const texto = (v: string | null) => (v?.trim() ? v.trim() : null);

  const { error } = await supabase
    .from('packing_lists')
    .update({
      contenedor: texto(d.contenedor),
      precinto: texto(d.precinto),
      guia_remision: texto(d.guia_remision),
      dam: texto(d.dam),
      supervisor_id: d.supervisor_id || null,
      turno: d.turno,
      fecha_carga: d.fecha_carga || null,
      hora_inicio: d.hora_inicio || null,
      hora_fin: d.hora_fin || null,
      filas_contenedor: d.filas_contenedor,
      sacos_por_fila: d.sacos_por_fila,
      ...(d.tope_kg !== undefined ? { tope_kg: d.tope_kg } : {}),
      observaciones: texto(d.observaciones),
    })
    .eq('id', packingId);

  if (error) return { ok: false, mensaje: mensajeDeBase(error, 'No se pudo guardar') };

  const plano = cambiaContenedor ? await reacomodar(packingId) : '';

  refrescar(packingId);
  return { ok: true, mensaje: `Datos del embarque guardados.${plano}` };
}

/* ==========================================================================
   CAMBIAR EL N.º DE PACKING DEL CONTENEDOR («Observaciones ERP 4», punto 13)
   --------------------------------------------------------------------------
   El sistema numeraba sus contenedores desde PL POT001 y la numeración real
   de Santa Mónica va por la 1123: los que ya se crearon hay que poder
   alinearlos. Se puede en cualquier estado —también despachado: el número
   no salió a SUNAT y los reportes leen el vigente— y queda en el historial
   (lo escribe la base). Si era el PL de su embarque, el embarque toma el
   nuevo (son el mismo packing). Las reglas y el «ya lo usa…» son de la base.
   ========================================================================== */
export async function cambiarNumeroPacking(packingId: number, numero: string): Promise<Resultado> {
  const permiso = await autorizar();
  if (permiso.error) return { ok: false, mensaje: permiso.error };

  const nuevo = normalizarNumeroPacking(numero);
  const forma = problemaNumeroPacking(nuevo);
  if (forma) return { ok: false, mensaje: forma };

  const supabase = await crearClienteServidor();
  const { data: pk } = await supabase
    .from('packing_lists').select('codigo, embarque_id').eq('id', packingId).maybeSingle();
  if (!pk) return { ok: false, mensaje: 'Ese packing ya no existe.' };
  if (normalizarNumeroPacking(pk.codigo as string).replace(/ /g, '') === nuevo.replace(/ /g, '')) {
    return { ok: true, mensaje: 'Es el mismo número: no había nada que cambiar.' };
  }

  const { data: problema } = await supabase.rpc('problema_numero_packing', {
    p_numero: nuevo, p_embarque_id: pk.embarque_id, p_packing_id: packingId, p_es_packing: true,
  });
  if (problema) return { ok: false, mensaje: String(problema) };

  const { data, error } = await supabase.from('packing_lists').update({ codigo: nuevo }).eq('id', packingId).select('codigo');
  if (error) {
    if (error.code === '23505') return { ok: false, mensaje: `El N.º de packing ${nuevo} lo acaba de tomar otro contenedor. Escriba otro.` };
    return { ok: false, mensaje: mensajeDeBase(error, 'No se pudo cambiar el número') };
  }
  if (!data?.length) return { ok: false, mensaje: 'No se pudo cambiar el número: su usuario no tiene permiso. Pídaselo a Gerencia u Operaciones.' };

  refrescar(packingId);
  revalidatePath(`/logistica/embarques/${pk.embarque_id}`);
  revalidatePath('/logistica/embarques');
  revalidatePath('/logistica/planificador');
  return { ok: true, mensaje: `Listo: ${pk.codigo} ahora es ${data[0].codigo}.` };
}
