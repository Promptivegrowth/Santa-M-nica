'use server';

/**
 * ============================================================================
 *  ACCIONES DE PEDIDO
 * ============================================================================
 *  Un pedido —lo que en Santa Mónica se llama PROFORMA— puede nacer por dos
 *  caminos, y los dos son legítimos:
 *
 *   1. DESDE UNA COTIZACIÓN
 *      Hubo negociación previa. El cliente recibió una oferta, la aceptó, y
 *      se pulsa «Convertir». El pedido hereda todo sin retipear nada.
 *      (Esa lógica vive en ventas/cotizaciones/acciones.ts)
 *
 *   2. DIRECTO
 *      El cliente habitual pide sin negociar. Aquí se registra el pedido de
 *      una vez, sin inventarse una cotización que nunca existió.
 *
 *  ¿Por qué importa la distinción? Porque el indicador «conversión de
 *  cotizaciones» solo tiene sentido si mide las ofertas que de verdad se
 *  hicieron. Si obligáramos a crear una cotización falsa para cada pedido
 *  directo, ese número diría siempre 100 % y no serviría para nada.
 * ============================================================================
 */
import { revalidatePath } from 'next/cache';
import { columnasContacto, type ContactoDocumento } from '@/lib/contactoDocumento';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { revisarTipoCambio } from '@/lib/moneda';
import { hoyEnLima } from '@/lib/fechas';
import { limpiarSacos } from '@/lib/sacosAlternativosServidor';
import { puedeVender, type Rol } from '@/lib/navegacion';
import { nombreRol, listaDeRoles } from '@/lib/permisosVentas';
import { obtenerTipoCambioSunat } from '@/lib/tipoCambioSunat';
import {
  elegirNumeroProforma, insertarConNumero, mensajeDelNumero, avisoNumeroTomado, proponerNumeroProforma,
} from '@/lib/numeroProformaServidor';
import { normalizarNumeroProforma, problemaNumeroProforma, motivoNoCambiarNumero } from '@/lib/numeroProforma';

/** Quienes registran pedidos (puedeVender). */
const VENDEN: Rol[] = ['gerencia', 'operaciones', 'comercial', 'comex'];

export type LineaPedido = {
  sku_presentacion_id: number;
  cantidad_tm: number;
  precio_lista_tm: number;
  precio_tm: number;
  descuento_pct: number;
  /** Otros pesos de saco que el cliente acepta (093), elegidos ya al registrar el pedido (Isaac, 30/11). */
  sacos_alternativos_kg?: number[] | null;
};

export type DatosPedido = {
  cliente_id: number;
  vendedor_id: number | null;
  destino_id: number | null;
  moneda: 'USD' | 'PEN';
  tipo_cambio: number;
  incoterm: 'EXW' | 'FOB' | 'CFR' | 'CIF' | 'DAP';
  oc_cliente: string | null;
  prioridad: 'baja' | 'normal' | 'alta' | 'urgente';
  fecha_solicitada: string;
  fecha_comprometida: string;
  observaciones: string | null;
  /** Opcional: el pedido se registra igual sin contacto. */
  contacto?: ContactoDocumento;
  /** Opcional: cuentas de cobro que se imprimirán en la proforma. */
  cuentas?: number[];
  lineas: LineaPedido[];
  /**
   * De qué día es el tipo de cambio y si lo trajo SUNAT o se escribió a mano.
   * La cotización ya lo guardaba; el pedido directo lo perdía y su ficha
   * decía «Anterior al tipo de cambio automático» aunque se hubiera traído de
   * SUNAT ese mismo día. Lo encontró la revisión de la Guía de uso.
   */
  tipo_cambio_fecha?: string | null;
  tipo_cambio_fuente?: 'sunat' | 'manual' | null;
  tipo_cambio_clase?: 'compra' | 'venta' | null;
  /**
   * El número de proforma (082): viene propuesto —el siguiente de la
   * numeración— y se puede cambiar por el número real de Santa Mónica.
   * `numero_propuesto` es el que mostró la pantalla: si no se tocó y otro
   * pedido lo toma mientras tanto, se usa el siguiente libre en vez de
   * rechazar el guardado. Sin `numero_proforma`, el sistema pone el propuesto.
   */
  numero_proforma?: string;
  numero_propuesto?: string | null;
  /** 083 · Si la proforma y el contrato llevan certificado de captura (costo adicional). */
  certificado_captura?: boolean | null;
};

export type Resultado =
  | { ok: true; id: number; numero: string; mensaje: string }
  | { ok: false; mensaje: string; campo?: string };

/* ==========================================================================
   CREAR PEDIDO DIRECTO
   ========================================================================== */
export async function crearPedidoDirecto(datos: DatosPedido): Promise<Resultado> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a iniciar sesión.' };

  if (!puedeVender(usuario.rol as Rol)) {
    return {
      ok: false,
      mensaje: `${nombreRol(usuario.rol)} no registra pedidos: lo hacen ${listaDeRoles(VENDEN)}.`,
    };
  }

  /* ---- Validación en el servidor ---- */
  if (!datos.cliente_id) {
    return { ok: false, mensaje: 'Elija el cliente que hace el pedido.', campo: 'cliente' };
  }
  if (!datos.lineas.length) {
    return { ok: false, mensaje: 'Agregue al menos un producto al pedido.', campo: 'lineas' };
  }
  /*
   * El tipo de cambio son soles por dólar, siempre. Un documento en soles con
   * un «1» aquí no se puede convertir después, y de ahí salían totales que
   * mezclaban monedas. La base lo rechaza igual, pero su mensaje no le sirve a
   * un comercial.
   */
  let problemaTc = revisarTipoCambio(datos.tipo_cambio);
  if (problemaTc) {
    //  Con el valor REAL de SUNAT del día en el mensaje (076), si se consigue.
    const sunat = await obtenerTipoCambioSunat(await crearClienteServidor(), hoyEnLima()).catch(() => null);
    if (sunat?.ok) problemaTc = revisarTipoCambio(datos.tipo_cambio, { valor: sunat.tc.valor, publicado_el: sunat.tc.publicado_el });
    return { ok: false, mensaje: problemaTc ?? 'Revise el tipo de cambio.', campo: 'tipo_cambio' };
  }
  //  Solo dos orígenes posibles; lo que no sea SUNAT se guarda como escrito a mano.
  const fuenteTc: 'sunat' | 'manual' = datos.tipo_cambio_fuente === 'sunat' ? 'sunat' : 'manual';
  const fechaTc = datos.tipo_cambio_fecha && /^\d{4}-\d{2}-\d{2}$/.test(datos.tipo_cambio_fecha)
    ? datos.tipo_cambio_fecha : hoyEnLima();
  const claseTc = fuenteTc === 'sunat' ? (datos.tipo_cambio_clase === 'compra' ? 'compra' : 'venta') : null;

  if (!datos.fecha_solicitada || !datos.fecha_comprometida) {
    return { ok: false, mensaje: 'Indique la fecha de solicitud y la fecha comprometida.', campo: 'fechas' };
  }
  if (datos.fecha_comprometida < datos.fecha_solicitada) {
    return {
      ok: false,
      mensaje: 'La fecha comprometida no puede ser anterior a la de solicitud.',
      campo: 'fechas',
    };
  }

  for (const [i, l] of datos.lineas.entries()) {
    const n = i + 1;
    if (!l.sku_presentacion_id) {
      return { ok: false, mensaje: `La línea ${n} no tiene producto seleccionado.`, campo: 'lineas' };
    }
    if (!(l.cantidad_tm > 0)) {
      return { ok: false, mensaje: `La cantidad de la línea ${n} debe ser mayor que cero.`, campo: 'lineas' };
    }
    if (l.descuento_pct < 0 || l.descuento_pct > 100) {
      return { ok: false, mensaje: `El descuento de la línea ${n} debe estar entre 0 y 100 %.`, campo: 'lineas' };
    }
  }

  const supabase = await crearClienteServidor();

  /* ---- Control de descuento ---- */
  const { data: pDesc } = await supabase
    .from('parametros').select('valor').eq('clave', 'descuento_max_sin_autorizacion').single();
  const topeDescuento = Number(pDesc?.valor ?? 3);
  const requiereAutorizacion = datos.lineas.some((l) => l.descuento_pct > topeDescuento);

  if (requiereAutorizacion && !['gerencia', 'operaciones'].includes(usuario.rol)) {
    return {
      ok: false,
      mensaje: `Hay líneas con descuento superior al ${topeDescuento} % permitido sin autorización. Pida a Gerencia u Operaciones que lo registre, o baje el descuento.`,
      campo: 'lineas',
    };
  }

  /* ---- Un pedido es un compromiso: el crédito del cliente sí importa ---- */
  const { data: cliente } = await supabase
    .from('clientes')
    .select('razon_social, bloqueado, motivo_bloqueo, dias_credito')
    .eq('id', datos.cliente_id)
    .single();

  if (cliente?.bloqueado) {
    return {
      ok: false,
      mensaje: `${cliente.razon_social} tiene el crédito bloqueado: ${cliente.motivo_bloqueo ?? 'sin motivo registrado'}. No se puede comprometer entrega hasta regularizarlo.`,
      campo: 'cliente',
    };
  }

  /* ---- Número de proforma (082) ----
     El que escribió (o aceptó) la persona. Antes lo ponía siempre el
     correlativo y no se podía cambiar; Santa Mónica tiene su numeración real. */
  const eleccion = await elegirNumeroProforma(supabase, datos.numero_proforma, datos.numero_propuesto);
  if (!eleccion.ok) return { ok: false, mensaje: eleccion.mensaje, campo: eleccion.campo };

  /* ---- Cabecera ----
     cotizacion_id queda en NULL a propósito: es lo que distingue un pedido
     directo de uno que vino de una oferta, y lo que permite que el indicador
     de conversión mida algo real. */
  const { data: pedido, error: errCab, numero: numeroProforma } = await insertarConNumero(supabase, eleccion, (numero_proforma) => ({
      numero_proforma,
      cotizacion_id: null,
      cliente_id: datos.cliente_id,
      vendedor_id: datos.vendedor_id,
      oc_cliente: datos.oc_cliente,
      moneda: datos.moneda,
      tipo_cambio: datos.tipo_cambio,
      tipo_cambio_fecha: fechaTc,
      tipo_cambio_fuente: fuenteTc,
      tipo_cambio_clase: claseTc,
      incoterm: datos.incoterm,
      destino_id: datos.destino_id,
      tipo_despacho: datos.incoterm === 'EXW' ? 'mercado_nacional' : 'exportacion',
      dias_credito: cliente?.dias_credito ?? 0,
      condicion_pago:
        (cliente?.dias_credito ?? 0) > 0 ? `Crédito ${cliente?.dias_credito} días` : 'Contado',
      prioridad: datos.prioridad,
      fecha_solicitada: datos.fecha_solicitada,
      fecha_comprometida: datos.fecha_comprometida,
      ciclo: 'pendiente_validacion',
      cobertura: 'pendiente_stock',
      situacion: 'sin_facturar',
      observaciones: datos.observaciones,
      ...columnasContacto(datos.contacto),
      //  083 · Decidido al registrar el pedido directo.
      certificado_captura: typeof datos.certificado_captura === 'boolean' ? datos.certificado_captura : null,
      creado_por: usuario.id,
    }));

  if (errCab || !pedido) {
    const delNumero = mensajeDelNumero(errCab);
    return {
      ok: false,
      campo: delNumero ? 'numero_proforma' : undefined,
      mensaje: delNumero ?? (/policy/i.test(errCab?.message ?? '')
        ? `${nombreRol(usuario.rol)} no tiene permiso para crear pedidos: lo hacen ${listaDeRoles(VENDEN)}.`
        : `No se pudo guardar el pedido: ${errCab?.message}`),
    };
  }

  /* ---- Líneas ---- */
  const { error: errLin } = await supabase.from('pedido_lineas').insert(
    datos.lineas.map((l, i) => ({
      pedido_id: pedido.id,
      sku_presentacion_id: l.sku_presentacion_id,
      cantidad_tm: l.cantidad_tm,
      precio_lista_tm: l.precio_lista_tm,
      precio_tm: l.precio_tm,
      descuento_pct: l.descuento_pct,
      descuento_autorizado_por: l.descuento_pct > topeDescuento ? usuario.id : null,
      /*
       * Sin costo aquí a propósito (067): el disparador de la base pone el
       * costo vigente de Finanzas para ese producto, o 0 si no hay. Así
       * también lo tienen los pedidos que registra Comex, que no ve costos.
       */
      costo_estimado_tm: null,
      sacos_alternativos_kg: limpiarSacos(l.sacos_alternativos_kg),
      orden: i + 1,
    }))
  );

  if (errLin) {
    // Una cabecera sin líneas no sirve de nada: se deshace
    await supabase.from('pedidos').delete().eq('id', pedido.id);
    return { ok: false, mensaje: `No se pudieron guardar las líneas: ${errLin.message}` };
  }

  /*
   * Las cuentas de cobro que se imprimirán en la proforma. Se guardan aparte
   * porque son muchas a muchas: una proforma puede llevar la cuenta en
   * dólares y la de detracción a la vez.
   */
  if (datos.cuentas?.length) {
    await supabase
      .from('pedido_cuentas')
      .insert(datos.cuentas.map((cuenta_id) => ({ pedido_id: pedido.id, cuenta_id })));
  }

  revalidatePath('/ventas/pedidos');
  revalidatePath('/panel');

  return {
    ok: true,
    id: pedido.id as number,
    numero: pedido.numero_proforma as string,
    mensaje: `Pedido ${pedido.numero_proforma} registrado con ${datos.lineas.length} línea(s).` +
      avisoNumeroTomado(eleccion.automatico, datos.numero_propuesto, numeroProforma),
  };
}

/* ==========================================================================
   CONFIRMAR Y CANCELAR UN PEDIDO
   --------------------------------------------------------------------------
   Todo pedido nace «pendiente de validación» (o «borrador»), pero no había
   ninguna pantalla para confirmarlo, y el Control de pedidos, el backorder,
   las necesidades de producción y los tableros solo cuentan los
   CONFIRMADOS. Un pedido nuevo se quedaba fuera de todo eso. Lo encontró la
   revisión de la Guía de uso.

   Validar es una decisión de jefatura —el precio, el crédito, la fecha—, así
   que la toman Gerencia y Operaciones, no quien vendió.
   ========================================================================== */
const PUEDEN_VALIDAR = ['gerencia', 'operaciones'];

export async function confirmarPedido(id: number): Promise<{ ok: boolean; mensaje: string }> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró.' };
  if (!PUEDEN_VALIDAR.includes(usuario.rol)) {
    return { ok: false, mensaje: 'Confirmar un pedido corresponde a Gerencia u Operaciones.' };
  }
  const supabase = await crearClienteServidor();
  const { data: p } = await supabase
    .from('pedidos').select('numero_proforma, ciclo, clientes(razon_social, bloqueado, motivo_bloqueo), pedido_lineas(id)')
    .eq('id', id).maybeSingle();
  if (!p) return { ok: false, mensaje: 'Ese pedido no existe.' };
  if (!['borrador', 'pendiente_validacion'].includes(String(p.ciclo))) {
    return { ok: false, mensaje: `${p.numero_proforma} ya está ${String(p.ciclo).replace('_', ' ')}.` };
  }
  const cli = Array.isArray(p.clientes) ? p.clientes[0] : p.clientes;
  if (cli?.bloqueado) {
    return { ok: false, mensaje: `${cli.razon_social} tiene el crédito bloqueado (${cli.motivo_bloqueo ?? 'sin motivo'}): no se puede confirmar.` };
  }
  if (!(p.pedido_lineas ?? []).length) return { ok: false, mensaje: 'El pedido no tiene productos.' };

  const { data, error } = await supabase.from('pedidos').update({ ciclo: 'confirmado' }).eq('id', id).select('id');
  if (error) return { ok: false, mensaje: `No se pudo confirmar: ${error.message}` };
  if (!data?.length) return { ok: false, mensaje: 'No tiene permiso para modificar este pedido.' };

  await supabase.rpc('registrar_evento', {
    p_entidad: 'pedidos', p_entidad_id: id, p_tipo: 'pedido_confirmado',
    p_descripcion: `${usuario.nombre} confirmó el pedido ${p.numero_proforma}.`, p_severidad: 'info',
  }).then(() => undefined, () => undefined);

  revalidatePath('/ventas/pedidos');
  revalidatePath(`/ventas/pedidos/${id}`);
  revalidatePath('/ventas/control');
  return { ok: true, mensaje: `${p.numero_proforma} confirmado. Ya cuenta en el Control de pedidos y en las necesidades de producción.` };
}

/**
 * Cancelar: con motivo, y soltando lo que tenía apartado para que vuelva a
 * estar disponible. No se cancela lo que ya salió ni lo que está metido en un
 * embarque vivo: primero hay que sacarlo de ahí.
 */
export async function cancelarPedido(id: number, motivo: string): Promise<{ ok: boolean; mensaje: string }> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró.' };
  if (!PUEDEN_VALIDAR.includes(usuario.rol)) {
    return { ok: false, mensaje: 'Cancelar un pedido corresponde a Gerencia u Operaciones.' };
  }
  const limpio = motivo.trim();
  if (limpio.length < 5) return { ok: false, mensaje: 'Explique por qué se cancela (al menos 5 caracteres): queda en el historial.' };

  const supabase = await crearClienteServidor();
  const { data: p } = await supabase.from('pedidos').select('numero_proforma, ciclo').eq('id', id).maybeSingle();
  if (!p) return { ok: false, mensaje: 'Ese pedido no existe.' };
  if (['despachado', 'cerrado', 'cancelado'].includes(String(p.ciclo))) {
    return { ok: false, mensaje: `${p.numero_proforma} ya está ${p.ciclo}: no se puede cancelar.` };
  }
  const { data: emb } = await supabase
    .from('embarque_pedidos').select('embarques!inner(numero, estado)').eq('pedido_id', id).neq('embarques.estado', 'cancelado');
  if ((emb ?? []).length) {
    const e = (emb ?? []).map((x) => (Array.isArray(x.embarques) ? x.embarques[0] : x.embarques)?.numero).join(', ');
    return { ok: false, mensaje: `${p.numero_proforma} está en el embarque ${e}. Sáquelo del embarque antes de cancelar.` };
  }

  //  Lo apartado vuelve a estar disponible, con el motivo en cada reserva.
  const { data: reservas } = await supabase
    .from('reservas').select('id, pedido_lineas!inner(pedido_id)').eq('pedido_lineas.pedido_id', id).in('estado', ['activa', 'en_preparacion']);
  for (const r of reservas ?? []) {
    const { error } = await supabase.rpc('reserva_liberar', { p_reserva_id: r.id, p_motivo: `Pedido ${p.numero_proforma} cancelado: ${limpio}` });
    if (error) return { ok: false, mensaje: `No se pudo soltar una reserva: ${error.message}` };
  }

  const { data, error } = await supabase.from('pedidos').update({ ciclo: 'cancelado' }).eq('id', id).select('id');
  if (error) return { ok: false, mensaje: `No se pudo cancelar: ${error.message}` };
  if (!data?.length) return { ok: false, mensaje: 'No tiene permiso para modificar este pedido.' };

  await supabase.rpc('registrar_evento', {
    p_entidad: 'pedidos', p_entidad_id: id, p_tipo: 'pedido_cancelado',
    p_descripcion: `${usuario.nombre} canceló el pedido ${p.numero_proforma}: ${limpio}`, p_severidad: 'advertencia',
  }).then(() => undefined, () => undefined);

  revalidatePath('/ventas/pedidos');
  revalidatePath(`/ventas/pedidos/${id}`);
  revalidatePath('/ventas/control');
  revalidatePath('/almacenes/reservas');
  return {
    ok: true,
    mensaje: `${p.numero_proforma} cancelado.${(reservas ?? []).length ? ` Se soltaron ${(reservas ?? []).length} reserva(s): ese stock vuelve a estar disponible.` : ''}`,
  };
}

/* ==========================================================================
   EL NÚMERO DE PROFORMA (082)
   --------------------------------------------------------------------------
   Oliver: «poder modificar el número de Proforma». Santa Mónica tiene su
   propia numeración real y el sistema ponía siempre la suya.

   · Al crear, el número viene PROPUESTO (el siguiente de la numeración, sin
     consumirlo) y se puede cambiar: numeroProformaPropuesto().
   · Después, «Cambiar número» en la ficha: cambiarNumeroProforma().
     Hasta cuándo: mientras no tenga un comprobante emitido y vigente (la
     factura o la boleta lo llevan impreso). Lo cambian los mismos que crean
     pedidos: Gerencia, Operaciones, Comercial y Comercio Exterior.
   Las reglas (único, no vacío, largo…) son las de src/lib/numeroProforma.ts
   y la base las vuelve a aplicar con los mismos textos.
   ========================================================================== */
export async function numeroProformaPropuesto(): Promise<{ ok: true; numero: string } | { ok: false; mensaje: string }> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a iniciar sesión.' };
  if (!puedeVender(usuario.rol as Rol)) {
    return { ok: false, mensaje: `${nombreRol(usuario.rol)} no crea pedidos: lo hacen ${listaDeRoles(VENDEN)}.` };
  }
  const numero = await proponerNumeroProforma(await crearClienteServidor());
  return numero
    ? { ok: true, numero }
    : { ok: false, mensaje: 'No se pudo calcular el próximo número de proforma. Vuelva a intentarlo.' };
}

export async function cambiarNumeroProforma(
  id: number,
  nuevo: string,
): Promise<{ ok: boolean; mensaje: string; numero?: string }> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a iniciar sesión.' };
  if (!puedeVender(usuario.rol as Rol)) {
    return {
      ok: false,
      mensaje: `${nombreRol(usuario.rol)} no cambia números de proforma: lo hacen ${listaDeRoles(VENDEN)}.`,
    };
  }

  const numero = normalizarNumeroProforma(nuevo);
  const forma = problemaNumeroProforma(numero);
  if (forma) return { ok: false, mensaje: forma };

  const supabase = await crearClienteServidor();
  const { data: p } = await supabase.from('pedidos').select('numero_proforma').eq('id', id).maybeSingle();
  if (!p) return { ok: false, mensaje: 'Ese pedido no existe.' };
  const anterior = String(p.numero_proforma);
  if (numero === normalizarNumeroProforma(anterior)) {
    return { ok: false, mensaje: `${anterior} ya es el número de este pedido: escriba el número nuevo.` };
  }

  //  Hasta cuándo: mientras no haya un comprobante emitido y vigente.
  const { data: fac } = await supabase
    .from('facturas').select('numero').eq('pedido_id', id).neq('estado', 'anulada')
    .order('fecha_emision').limit(1).maybeSingle();
  const bloqueo = motivoNoCambiarNumero(fac?.numero as string | undefined);
  if (bloqueo) return { ok: false, mensaje: bloqueo };

  //  ¿Libre? La base contesta con el mismo texto que daría al guardar.
  const { data: problema } = await supabase.rpc('problema_numero_proforma', { p_numero: numero, p_pedido_id: id });
  if (problema) return { ok: false, mensaje: String(problema) };

  const { data, error } = await supabase
    .from('pedidos').update({ numero_proforma: numero }).eq('id', id).select('id, numero_proforma');
  if (error) return { ok: false, mensaje: mensajeDelNumero(error) ?? `No se pudo cambiar el número: ${error.message}` };
  if (!data?.length) {
    return { ok: false, mensaje: `No tiene permiso para modificar este pedido: lo hacen ${listaDeRoles(VENDEN)}.` };
  }
  const final = String(data[0].numero_proforma);
  //  El historial (de X a Y, quién y cuándo) lo escribe la base al guardar.

  /*
   * Lo que ya salió con el número anterior. El contrato es una copia firmada
   * de la proforma (no se reescribe por debajo): hay que generarlo otra vez.
   * Los PDF/Excel ya descargados, el packing o el reporte de carga impresos
   * también lo llevan; lo que se genere desde ahora dirá el número nuevo.
   */
  const [{ data: contratos }, { count: descargas }, { count: embarques }] = await Promise.all([
    supabase.from('contratos').select('numero').eq('pedido_id', id).order('revision', { ascending: false }),
    supabase.from('eventos').select('id', { count: 'exact', head: true })
      .eq('entidad', 'pedidos').eq('entidad_id', id).eq('tipo', 'documento_descargado'),
    supabase.from('embarque_pedidos').select('pedido_id', { count: 'exact', head: true }).eq('pedido_id', id),
  ]);
  const avisos: string[] = [];
  if ((contratos ?? []).length) {
    avisos.push(
      `Tiene ${(contratos ?? []).length === 1 ? 'un contrato generado' : `${(contratos ?? []).length} contratos generados`} con el número anterior ` +
      `(${contratos![0].numero}): genere el contrato otra vez desde «Contrato» para que lleve ${final}.`
    );
  }
  if ((descargas ?? 0) > 0 || (embarques ?? 0) > 0) {
    avisos.push(
      'Los documentos que ya se descargaron o imprimieron (PDF o Excel de la proforma, packing, reporte de carga) llevan el ' +
      'número anterior: vuelva a descargarlos antes de enviarlos.'
    );
  }

  revalidatePath('/ventas/pedidos');
  revalidatePath(`/ventas/pedidos/${id}`);
  revalidatePath(`/ventas/pedidos/${id}/contrato`);
  revalidatePath('/ventas/control');
  revalidatePath('/panel');
  return {
    ok: true,
    numero: final,
    mensaje: `Listo: la proforma ${anterior} ahora es ${final}. Queda en el historial del pedido.` +
      (avisos.length ? ` ${avisos.join(' ')}` : ''),
  };
}

/* ==========================================================================
   ELIMINAR UN PEDIDO (085)
   --------------------------------------------------------------------------
   «Observaciones ERP 4», punto 13 (Oliver): «permitir eliminar proformas».
   Lo hace SOLO Gerencia (el «acceso total»), con motivo. Los demás tienen
   «Cancelar pedido» (Gerencia u Operaciones), que lo deja sin efecto sin
   borrarlo.

   QUÉ LO IMPIDE (la regla vive en la base: problema_eliminar_pedido)
   Lo que ya dependa de él y no se puede deshacer borrando: un comprobante
   (aunque esté anulado: es un documento tributario), un embarque no
   cancelado, packing, un despacho, o reservas vigentes. Con reservas, lo
   seguro es «Cancelar pedido» primero: las suelta con constancia; después
   se elimina.

   QUÉ SE BORRA Y QUÉ QUEDA
   Se van sus líneas, sus contratos generados, sus alertas y las reservas ya
   sueltas. Su historial (eventos y auditoría) se conserva, con el motivo.
   La cotización de origen vuelve a estar disponible (aprobada si tenía la
   firma, si no borrador) o se elimina también, si se marca.
   ========================================================================== */
export async function eliminarPedido(
  id: number,
  motivo: string,
  conCotizacion = false,
): Promise<{ ok: boolean; mensaje: string }> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a iniciar sesión.' };
  if (usuario.rol !== 'gerencia') {
    return {
      ok: false,
      mensaje: `${nombreRol(usuario.rol)} no elimina pedidos: lo hace solo ${listaDeRoles(['gerencia'])}. ` +
        'Para dejarlo sin efecto use «Cancelar pedido» (Gerencia u Operaciones).',
    };
  }
  const limpio = motivo.trim();
  if (limpio.length < 5) return { ok: false, mensaje: 'Explique por qué se elimina (al menos 5 caracteres): queda en el historial.' };

  const supabase = await crearClienteServidor();
  const { data, error } = await supabase.rpc('eliminar_pedido', {
    p_pedido_id: id, p_motivo: limpio, p_con_cotizacion: conCotizacion,
  });
  if (error) {
    const m = String(error.message ?? '');
    return {
      ok: false,
      mensaje: m && !/violates|constraint|column|relation|syntax|function/i.test(m)
        ? m
        : 'No se pudo eliminar el pedido. Vuelva a intentarlo; si se repite, avise a Sistemas.',
    };
  }
  revalidatePath('/ventas/pedidos');
  revalidatePath('/ventas/cotizaciones');
  revalidatePath('/ventas/control');
  revalidatePath('/almacenes/reservas');
  revalidatePath('/panel');
  return { ok: true, mensaje: String(data) };
}
