'use server';

/**
 * ============================================================================
 *  ACCIONES SOBRE RESERVAS
 * ============================================================================
 *  Aquí vive la operación que resuelve el problema que planteó el cliente:
 *  soltar un apartado que ya no corresponde, para que ese producto vuelva a
 *  estar disponible para vender.
 *
 *  Dos decisiones deliberadas:
 *
 *  1. LIBERAR EXIGE MOTIVO. No es burocracia: hoy nadie sabe por qué el stock
 *     figuraba apartado, y sin motivo el mismo problema se repite el mes que
 *     viene. La base de datos rechaza motivos de menos de 5 caracteres, así
 *     que la validación de aquí solo adelanta el aviso.
 *
 *  2. LIBERAR NO BORRA. La reserva pasa a estado «liberada» y conserva quién,
 *     cuándo y por qué. El Kardex y el historial quedan íntegros.
 * ============================================================================
 */
import { revalidatePath } from 'next/cache';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { traerTodo } from '@/lib/traerTodo';
import { etiquetaClave } from '@/lib/etiquetas';
import { equivalentesDeclarados } from '@/lib/equivalentesSku';
import { lugarDe } from '@/lib/bodegasSalida';
import {
  ROLES_APARTAN_STOCK, ROLES_LIBERAN_CUALQUIER_RESERVA, puedeApartarStock, motivoNoLiberar,
  nombreRol, listaDeRoles,
} from '@/lib/permisosVentas';

export type Resultado = { ok: true; mensaje: string } | { ok: false; mensaje: string };

/**
 * Un rechazo de la base, en castellano. Las funciones de la base ya escriben
 * sus motivos para el usuario; lo que NO puede llegar a la pantalla es lo
 * técnico: «new row violates row-level security policy for table…», un
 * nombre de columna o de restricción. Se traduce por el código del error.
 */
function motivoDeLaBase(error: { message?: string; code?: string } | null, accion: string): string {
  const m = String(error?.message ?? '').replace(/^ERROR:\s*/i, '').trim();
  if (error?.code === '42501' || /row-level security|permission denied|violates.*policy/i.test(m)) {
    //  42501 también lo usa reserva_liberar con su propio texto, que sí sirve.
    if (m && !/row-level security|permission denied|violates.*policy/i.test(m)) return m;
    return `No tiene permiso para ${accion}. Lo hacen ${listaDeRoles(ROLES_APARTAN_STOCK)}.`;
  }
  if (error?.code === '23503') return 'El lote, la bodega o la línea del pedido ya no existen. Recargue la pantalla.';
  if (error?.code === '23514' || error?.code === '23502' || error?.code === '22P02') {
    return `Los datos no son válidos para ${accion}. Revise los kilos y los bultos y vuelva a intentarlo.`;
  }
  //  Un mensaje con aspecto técnico (nombres en inglés o de columnas) no se enseña tal cual.
  if (!m || /violates|constraint|column|relation|syntax|null value/i.test(m)) {
    return `No se pudo ${accion}. Recargue la pantalla y vuelva a intentarlo; si se repite, avise a Sistemas.`;
  }
  return m;
}

export async function liberarReserva(reservaId: number, motivo: string): Promise<Resultado> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a entrar.' };

  if (!puedeApartarStock(usuario.rol)) {
    return {
      ok: false,
      mensaje: `${nombreRol(usuario.rol)} no libera reservas: lo hacen ${listaDeRoles(ROLES_APARTAN_STOCK)}.`,
    };
  }

  const limpio = motivo.trim();
  if (limpio.length < 5) {
    return {
      ok: false,
      mensaje: 'Explique por qué se libera, con al menos 5 caracteres. Ese texto queda en el historial del lote.',
    };
  }
  if (limpio.length > 300) {
    return { ok: false, mensaje: 'El motivo no puede superar los 300 caracteres.' };
  }

  const supabase = await crearClienteServidor();

  /*
   * Una reserva ajena solo la liberan Gerencia u Operaciones (lo exige
   * reserva_liberar). Se dice antes de llamar a la base, con la misma regla
   * que apaga el botón en la pantalla.
   */
  const { data: reserva } = await supabase
    .from('reservas').select('creado_por, estado').eq('id', reservaId).maybeSingle();
  if (!reserva) return { ok: false, mensaje: 'Esa reserva ya no existe. Recargue la pantalla.' };
  const noPuede = motivoNoLiberar(usuario.rol, usuario.id, reserva.creado_por as string | null);
  if (noPuede) return { ok: false, mensaje: noPuede };

  const { error } = await supabase.rpc('reserva_liberar', {
    p_reserva_id: reservaId,
    p_motivo: limpio,
  });

  if (error) return { ok: false, mensaje: motivoDeLaBase(error, 'liberar esta reserva') };

  // Todo lo que cambia de número al soltar stock.
  revalidatePath('/almacenes/reservas');
  revalidatePath('/almacenes/existencias');
  revalidatePath('/ventas/disponibilidad');
  revalidatePath('/panel');

  return { ok: true, mensaje: 'Reserva liberada. El stock ya figura como disponible.' };
}

/**
 * «Descomprometer» una proforma (Dany, 01/12): suelta de una vez lo apartado
 * para el pedido sin cancelarlo, para volver a apartar desde otro almacén o
 * dejar el stock libre. Es reserva_liberar() reserva por reserva, con la misma
 * regla: lo ajeno solo lo sueltan Gerencia u Operaciones; eso se salta y se
 * dice. Lo que ya está cargado en un contenedor (en preparación) no se toca:
 * primero se quita del packing.
 */
export async function liberarApartadoDelPedido(pedidoId: number, motivo: string): Promise<Resultado> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a entrar.' };
  if (!puedeApartarStock(usuario.rol)) {
    return { ok: false, mensaje: `${nombreRol(usuario.rol)} no libera reservas: lo hacen ${listaDeRoles(ROLES_APARTAN_STOCK)}.` };
  }
  const limpio = motivo.trim();
  if (limpio.length < 5) return { ok: false, mensaje: 'Explique por qué se libera, con al menos 5 caracteres.' };
  if (limpio.length > 300) return { ok: false, mensaje: 'El motivo no puede superar los 300 caracteres.' };

  const supabase = await crearClienteServidor();
  const { data: filas } = await supabase
    .from('reservas')
    .select('id, creado_por, estado, peso_neto_kg, pedido_lineas!inner(pedido_id)')
    .eq('pedido_lineas.pedido_id', pedidoId)
    .in('estado', ['activa', 'en_preparacion']);
  const vivas = filas ?? [];
  const activas = vivas.filter((r) => r.estado === 'activa');
  const enPreparacion = vivas.length - activas.length;
  const propias = activas.filter((r) => !motivoNoLiberar(usuario.rol, usuario.id, r.creado_por as string | null));
  const ajenas = activas.length - propias.length;

  if (!activas.length) {
    return {
      ok: false,
      mensaje: enPreparacion
        ? `Lo apartado de este pedido ya está cargado en un contenedor (${enPreparacion} reserva${enPreparacion === 1 ? '' : 's'}): primero quítelo del packing.`
        : 'Este pedido no tiene stock apartado.',
    };
  }
  if (!propias.length) {
    return { ok: false, mensaje: 'Todo lo apartado de este pedido lo apartó otra persona: solo Gerencia u Operaciones pueden liberarlo.' };
  }

  let liberadas = 0;
  let kg = 0;
  const fallos: string[] = [];
  for (const r of propias) {
    const { error } = await supabase.rpc('reserva_liberar', { p_reserva_id: r.id, p_motivo: limpio });
    if (error) { fallos.push(motivoDeLaBase(error, 'liberar una reserva')); continue; }
    liberadas += 1;
    kg += Number(r.peso_neto_kg ?? 0);
  }

  for (const ruta of ['/almacenes/reservas', '/almacenes/existencias', '/ventas/disponibilidad', '/panel']) revalidatePath(ruta);
  revalidatePath(`/ventas/pedidos/${pedidoId}`);

  const tmTexto = (kg / 1000).toLocaleString('es-PE', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const notas = [
    ajenas ? `${ajenas} apartada${ajenas === 1 ? '' : 's'} por otra persona quedan (las liberan Gerencia u Operaciones)` : '',
    enPreparacion ? `${enPreparacion} ya cargada${enPreparacion === 1 ? '' : 's'} en un contenedor quedan (primero se quitan del packing)` : '',
    fallos.length ? `${fallos.length} no se pudo liberar: ${fallos[0]}` : '',
  ].filter(Boolean);
  if (!liberadas) return { ok: false, mensaje: notas.join('. ') + '.' };
  return {
    ok: true,
    mensaje: `Liberadas ${liberadas} reserva${liberadas === 1 ? '' : 's'} (${tmTexto} TM): ese stock ya está disponible.` +
      (notas.length ? ' ' + notas.join('. ') + '.' : ''),
  };
}

/**
 * Ejecuta la expiración automática de reservas vencidas.
 *
 * En producción esto lo dispara una tarea programada, pero se expone también
 * como botón: en la reunión quedó claro que hacía falta poder «limpiar ahora»
 * sin esperar al proceso nocturno.
 */
export async function expirarReservasVencidas(): Promise<Resultado> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a entrar.' };
  if (!ROLES_LIBERAN_CUALQUIER_RESERVA.includes(usuario.rol)) {
    return {
      ok: false,
      mensaje: `${nombreRol(usuario.rol)} no ejecuta la expiración masiva: lo hacen ${listaDeRoles(ROLES_LIBERAN_CUALQUIER_RESERVA)}.`,
    };
  }

  const supabase = await crearClienteServidor();
  const { data, error } = await supabase.rpc('reservas_expirar_vencidas');

  if (error) return { ok: false, mensaje: motivoDeLaBase(error, 'liberar las reservas vencidas') };

  revalidatePath('/almacenes/reservas');
  revalidatePath('/almacenes/existencias');
  revalidatePath('/ventas/disponibilidad');
  revalidatePath('/panel');

  const n = Number(data ?? 0);
  return {
    ok: true,
    mensaje:
      n === 0
        ? 'No había ninguna reserva vencida: todo está al día.'
        : `Se liberaron ${n} reservas vencidas. Ese stock vuelve a estar disponible.`,
  };
}

/* ==========================================================================
   CREAR UNA RESERVA
   --------------------------------------------------------------------------
   Reservar es apartar kilos de UN LOTE CONCRETO en UNA BODEGA CONCRETA para
   UNA LÍNEA de un pedido. No se aparta «pota en general»: se aparta el pallet
   SM 26 02 0168 de Freeko, porque llegado el despacho hay que ir a buscarlo.

   POR QUÉ NO SE RESERVA SOLO AL CONVERTIR LA COTIZACIÓN
   Porque el sistema no puede decidir por almacén QUÉ pallet conviene sacar.
   Esa elección tiene criterio: lo más antiguo primero para que no se venza, o
   el que está en la bodega desde la que sale el contenedor para no pagar un
   traslado. Reservar automáticamente el primer lote que apareciera daría un
   resultado peor que dejarlo elegir, y encima invisible.

   Lo que sí hace el sistema es no dejar equivocarse: comprueba el disponible
   real, el estado de calidad, que el lote sea del producto correcto y que no
   se pase de lo que el cliente pidió.
   ========================================================================== */

export type ResultadoReserva =
  | { ok: true; id: number; mensaje: string }
  | { ok: false; mensaje: string };

/*
 * Quién aparta stock: ROLES_APARTAN_STOCK (src/lib/permisosVentas.ts). Es la
 * misma lista que usa el botón y la que exige la base (política
 * reservas_apartar, 076).
 */

export type DatosReserva = {
  pedido_linea_id: number;
  lote_id: number;
  almacen_id: number;
  bultos: number;
  peso_neto_kg: number;
  /** Días hasta el vencimiento. Si no viene, se usa el parámetro configurado. */
  dias?: number;
  observaciones?: string | null;
  /**
   * Observaciones de octubre, punto 10: permite cubrir la línea con un pallet
   * de un SKU EQUIVALENTE (misma especie y mismo corte, otra presentación o
   * formato). Sin esta marca, el pallet tiene que ser del SKU pedido.
   */
  equivalente?: boolean;
};

/**
 * ¿Son equivalentes dos productos? Misma especie y mismo corte: es lo que el
 * cliente compra. Cambia la presentación, el formato o la talla, que es lo que
 * Comercial puede acordar con él. Un pallet de merluza nunca es equivalente a
 * una línea de pota.
 *
 * O un equivalente DECLARADO en la ficha del producto (098, Isaac 30/11):
 * «Filete B» ↔ «Filete L-P», el mismo producto con otro nombre.
 */
async function sonEquivalentes(
  supabase: Awaited<ReturnType<typeof crearClienteServidor>>,
  pedido: number,
  ofrecido: number
): Promise<{ ok: boolean; pedidoTexto: string; ofrecidoTexto: string }> {
  const { data } = await supabase
    .from('sku_presentaciones')
    .select('id, sku_id, skus(codigo, corte, especie_id), presentaciones(descripcion)')
    .in('id', [pedido, ofrecido]);
  const de = (id: number) => {
    const f = (data ?? []).find((x) => Number(x.id) === id);
    const s = Array.isArray(f?.skus) ? f.skus[0] : f?.skus;
    const pr = Array.isArray(f?.presentaciones) ? f.presentaciones[0] : f?.presentaciones;
    return { sku: Number(f?.sku_id), especie: s?.especie_id, corte: String(s?.corte ?? '').trim().toLowerCase(), texto: `${s?.codigo ?? '?'} ${pr?.descripcion ?? ''}`.trim() };
  };
  const a = de(pedido);
  const b = de(ofrecido);
  const mismoCorte = !!a.especie && a.especie === b.especie && a.corte === b.corte;
  const declarados = mismoCorte ? new Map<number, number[]>() : await equivalentesDeclarados(supabase, [a.sku]);
  const declarado = !!a.especie && a.especie === b.especie && (declarados.get(a.sku) ?? []).includes(b.sku);
  return { ok: mismoCorte || declarado, pedidoTexto: a.texto, ofrecidoTexto: b.texto };
}

/** Cifra con separador de miles, para los mensajes. */
function kg(n: number): string {
  return n.toLocaleString('es-PE', { maximumFractionDigits: 1 }) + ' kg';
}

/** Refresca todo lo que cambia al apartar o soltar stock. */
function refrescarReservas(pedidoId?: number) {
  revalidatePath('/almacenes/reservas');
  revalidatePath('/ventas/disponibilidad');
  revalidatePath('/almacenes/existencias');
  revalidatePath('/ventas/pedidos');
  revalidatePath('/ventas/control');
  if (pedidoId) revalidatePath('/ventas/pedidos/' + pedidoId);
}

export async function crearReserva(d: DatosReserva): Promise<ResultadoReserva> {
  const usuario = await obtenerUsuarioActual();
  if (!usuario) return { ok: false, mensaje: 'Su sesión expiró. Vuelva a entrar.' };
  if (!puedeApartarStock(usuario.rol)) {
    return {
      ok: false,
      mensaje: `${nombreRol(usuario.rol)} no aparta stock: lo hacen ${listaDeRoles(ROLES_APARTAN_STOCK)}.`,
    };
  }

  if (!d.pedido_linea_id) return { ok: false, mensaje: 'Falta indicar para qué línea del pedido es.' };
  if (!d.lote_id || !d.almacen_id) return { ok: false, mensaje: 'Elija el lote que se va a apartar.' };
  if (!(d.peso_neto_kg > 0)) return { ok: false, mensaje: 'El peso a reservar tiene que ser mayor que cero.' };
  if (!(d.bultos > 0)) return { ok: false, mensaje: 'Indique cuántos bultos se apartan.' };

  const supabase = await crearClienteServidor();

  /* ---- 1. El lote tiene que existir, tener saldo y estar liberado ---- */
  const { data: stock } = await supabase
    .from('v_stock_lote')
    .select('codigo_pallet, fisico_kg, disponible_kg, bloqueado_kg, fisico_bultos')
    .eq('lote_id', d.lote_id)
    .eq('almacen_id', d.almacen_id)
    .maybeSingle();

  if (!stock) return { ok: false, mensaje: 'Ese lote ya no tiene saldo en esa bodega.' };

  const pallet = String(stock.codigo_pallet);

  if (Number(stock.bloqueado_kg) > 0) {
    return {
      ok: false,
      mensaje:
        `El pallet ${pallet} está bloqueado por calidad y no se puede apartar. ` +
        'Revise su dictamen en Stock / Inventarios › Calidad: mientras esté observado, inmovilizado o ' +
        'en espera de resultados, no sale de cámara.',
    };
  }

  const disponible = Number(stock.disponible_kg);
  if (d.peso_neto_kg > disponible + 0.001) {
    return {
      ok: false,
      mensaje:
        `Del pallet ${pallet} solo quedan ${kg(disponible)} disponibles y está pidiendo ` +
        `${kg(d.peso_neto_kg)}. El resto está apartado para otro pedido o bloqueado por calidad.`,
    };
  }

  /* ---- 2. Ni más de lo pedido, ni de otro producto ---- */
  const { data: linea } = await supabase
    .from('pedido_lineas')
    .select('cantidad_tm, pedido_id, sku_presentacion_id, pedidos(numero_proforma, situacion)')
    .eq('id', d.pedido_linea_id)
    .maybeSingle();

  if (!linea) return { ok: false, mensaje: 'Esa línea de pedido ya no existe.' };

  /*
   * El pedido no tiene un campo «estado»: lleva `situacion` —dónde va la
   * facturación— y `cobertura` —cuánto stock tiene apartado—. Lo que impide
   * apartar más es que ya se haya facturado: eso significa que el producto
   * salió, y apartarle stock a un pedido despachado retendría kilos que
   * nadie va a ir a buscar.
   */
  const ped = Array.isArray(linea.pedidos) ? linea.pedidos[0] : linea.pedidos;
  const yaFacturado = ['facturado', 'parcialmente_cobrado', 'cobrado'];
  if (yaFacturado.includes(String(ped?.situacion))) {
    return {
      ok: false,
      mensaje:
        `El pedido ${ped?.numero_proforma} ya está ${String(ped?.situacion).replace('_', ' ')}: ` +
        'su mercadería salió y no admite apartar más stock.',
    };
  }

  /*
   * El lote tiene que ser del producto que se pidió. Apartar un pallet de
   * merluza para una línea de pota cuadraría en kilos, y sería un error que
   * solo se descubriría el día de la carga, con el contenedor esperando.
   */
  const { data: lote } = await supabase
    .from('lotes').select('sku_presentacion_id').eq('id', d.lote_id).maybeSingle();

  /*
   * SKU EQUIVALENTE (octubre, punto 10). Si el pallet es de otro SKU, solo
   * pasa si se pidió expresamente y si de verdad es equivalente. La
   * trazabilidad —qué se pidió y qué se apartó— la guarda la base sola
   * (reservas.sku_solicitado_id / sku_reservado_id).
   */
  let notaEquivalente: string | null = null;
  if (Number(lote?.sku_presentacion_id) !== Number(linea.sku_presentacion_id)) {
    if (!d.equivalente) {
      return { ok: false, mensaje: `El pallet ${pallet} no es del producto de esta línea del pedido.` };
    }
    const eq = await sonEquivalentes(supabase, Number(linea.sku_presentacion_id), Number(lote?.sku_presentacion_id));
    if (!eq.ok) {
      return {
        ok: false,
        mensaje: `El pallet ${pallet} (${eq.ofrecidoTexto}) no es equivalente a lo pedido (${eq.pedidoTexto}): ` +
          'tiene que ser la misma especie y el mismo corte, o un equivalente declarado en la ficha del producto.',
      };
    }
    notaEquivalente = `SKU equivalente: se pidió ${eq.pedidoTexto} y se apartó ${eq.ofrecidoTexto}.`;
  }

  const { data: yaReservado } = await supabase
    .from('reservas')
    .select('peso_neto_kg')
    .eq('pedido_linea_id', d.pedido_linea_id)
    .in('estado', ['activa', 'en_preparacion', 'consumida']);

  const apartado = (yaReservado ?? []).reduce((s, r) => s + Number(r.peso_neto_kg), 0);
  const pedidoKg = Number(linea.cantidad_tm) * 1000;
  const falta = pedidoKg - apartado;

  if (falta <= 0.001) {
    return {
      ok: false,
      mensaje: `Esta línea ya está cubierta por completo: ${(apartado / 1000).toFixed(2)} TM de ${(pedidoKg / 1000).toFixed(2)} TM pedidas.`,
    };
  }
  if (d.peso_neto_kg > falta + 0.001) {
    return {
      ok: false,
      mensaje: `Se pasaría de lo pedido: faltan ${kg(falta)} por cubrir y está apartando ${kg(d.peso_neto_kg)}.`,
    };
  }

  /* ---- 3. El plazo sale del parámetro configurado ---- */
  const { data: param } = await supabase
    .from('parametros').select('valor').eq('clave', 'reserva_dias_vencimiento').maybeSingle();

  const dias = d.dias ?? Number(param?.valor ?? 15);
  const vence = new Date(Date.now() + dias * 86400000).toISOString();

  /* ---- 4. Se aparta ---- */
  const { data: creada, error } = await supabase
    .from('reservas')
    .insert({
      pedido_linea_id: d.pedido_linea_id,
      lote_id: d.lote_id,
      almacen_id: d.almacen_id,
      bultos: Math.round(d.bultos),
      peso_neto_kg: d.peso_neto_kg,
      estado: 'activa',
      vence_el: vence,
      creado_por: usuario.id,
      observaciones: [notaEquivalente, d.observaciones?.trim()].filter(Boolean).join(' ') || null,
    })
    .select('id')
    .single();

  if (error) return { ok: false, mensaje: motivoDeLaBase(error, 'apartar stock') };

  await supabase.rpc('registrar_evento', {
    p_entidad: 'reservas',
    p_entidad_id: creada.id,
    p_tipo: 'reserva_creada',
    p_descripcion:
      `Se apartaron ${kg(d.peso_neto_kg)} del pallet ${pallet} para el pedido ` +
      `${ped?.numero_proforma}, con vencimiento a ${dias} días` +
      (notaEquivalente ? `. ${notaEquivalente}` : ''),
    p_severidad: 'info',
    p_metadatos: { pallet, kg: d.peso_neto_kg, bultos: d.bultos, dias },
  }).then(() => undefined, () => undefined);

  refrescarReservas(linea.pedido_id as number);

  const restante = falta - d.peso_neto_kg;
  return {
    ok: true,
    id: creada.id as number,
    mensaje:
      `Apartados ${kg(d.peso_neto_kg)} del pallet ${pallet}. ` +
      (notaEquivalente ? `${notaEquivalente} ` : '') +
      (restante > 0.001
        ? `Faltan ${kg(restante)} para cubrir la línea.`
        : 'La línea queda cubierta al 100 %.'),
  };
}

/* ==========================================================================
   LOTES CANDIDATOS PARA UNA LÍNEA
   --------------------------------------------------------------------------
   Los lotes que sirven para cubrir una línea, ordenados por antigüedad: lo
   más viejo primero. Es el criterio que evita que el stock se venza en cámara,
   y el que hoy almacén aplica de memoria.
   ========================================================================== */
export type LoteCandidato = {
  lote_id: number;
  almacen_id: number;
  codigo_pallet: string;
  almacen: string;
  /** Lugar de salida (Dany 01/12): «Santa Mónica» junta sus cámaras; Freeko, Depsa… uno cada una. */
  lugar: string;
  fecha_produccion: string;
  meses: number;
  disponible_kg: number;
  fisico_bultos: number;
  /** Kilos por bulto, para proponer cuántos bultos salen de los kilos. */
  kg_por_bulto: number;
  /** El SKU del pallet y, si no es el pedido, que es un equivalente (punto 10). */
  sku_presentacion_id: number;
  sku: string;
  equivalente: boolean;
  /**
   * Isaac (01/12): «debería indicar de qué producto SKU equivalente es». El
   * producto completo del pallet (especie · formato · corte), su presentación
   * con congelamiento y saco, y en qué se diferencia de lo pedido.
   */
  producto_detalle: string;
  presentacion_detalle: string;
  diferencia: string;
};

export type OpcionesDeLinea = {
  candidatos: LoteCandidato[];
  faltaKg: number;
  pedidoKg: number;
  producto: string;
  aviso: string | null;
};

export async function lotesParaLinea(
  pedidoLineaId: number,
  /** Incluir pallets de SKU equivalentes (misma especie y corte). Punto 10. */
  conEquivalentes = false
): Promise<OpcionesDeLinea> {
  const supabase = await crearClienteServidor();
  const vacio: OpcionesDeLinea = { candidatos: [], faltaKg: 0, pedidoKg: 0, producto: '', aviso: null };

  const { data: linea } = await supabase
    .from('pedido_lineas')
    .select('cantidad_tm, sku_presentacion_id, pedidos(tipo_despacho), sku_presentaciones(sku_id, presentaciones(peso_bulto_kg, descripcion, congelamiento), skus(codigo, corte, especie_id, especies(nombre)))')
    .eq('id', pedidoLineaId)
    .maybeSingle();

  if (!linea) return vacio;

  const sp = Array.isArray(linea.sku_presentaciones) ? linea.sku_presentaciones[0] : linea.sku_presentaciones;
  const presentacion = Array.isArray(sp?.presentaciones) ? sp.presentaciones[0] : sp?.presentaciones;
  const sku = Array.isArray(sp?.skus) ? sp.skus[0] : sp?.skus;
  const especie = Array.isArray(sku?.especies) ? sku.especies[0] : sku?.especies;

  const producto = `${sku?.codigo ?? ''} · ${especie?.nombre ?? ''} · ${sku?.corte ?? ''}`.trim();
  const congelaPedido = String(presentacion?.congelamiento ?? '');
  const kgPorBulto = Number(presentacion?.peso_bulto_kg ?? 0) || 1;

  const { data: reservado } = await supabase
    .from('reservas').select('peso_neto_kg')
    .eq('pedido_linea_id', pedidoLineaId)
    .in('estado', ['activa', 'en_preparacion', 'consumida']);

  const pedidoKg = Number(linea.cantidad_tm) * 1000;
  const apartado = (reservado ?? []).reduce((s, r) => s + Number(r.peso_neto_kg), 0);
  const faltaKg = Math.max(0, pedidoKg - apartado);

  /*
   * Un pallet «Solo mercado nacional» (061) solo se ofrece a pedidos de
   * mercado nacional. La base rechazaría la reserva de todos modos; no
   * ofrecerlo evita que «apartar en lote» se quede a medias.
   */
  const pedido = Array.isArray(linea.pedidos) ? linea.pedidos[0] : linea.pedidos;
  const esNacional = (pedido as { tipo_despacho?: string } | null)?.tipo_despacho === 'mercado_nacional';
  /*
   * Los productos que sirven: el pedido y, si se piden, sus equivalentes
   * —misma especie y mismo corte, y los declarados en la ficha del producto
   * (098: «Filete B» ↔ «Filete L-P»)—. Se traen con su presentación para
   * saber los kilos por bulto de cada uno, que no tienen por qué ser los mismos.
   */
  const declarados = (await equivalentesDeclarados(supabase, [Number(sp?.sku_id)])).get(Number(sp?.sku_id)) ?? [];
  const { data: deDeclarados } = conEquivalentes && declarados.length
    ? await supabase
        .from('sku_presentaciones')
        .select('id, skus!inner(codigo, corte, especie_id, especies(nombre), formatos(nombre)), presentaciones(descripcion, peso_bulto_kg, congelamiento)')
        .in('sku_id', declarados)
    : { data: [] };
  const { data: candidatosSku } = conEquivalentes
    ? await supabase
        .from('sku_presentaciones')
        .select('id, skus!inner(codigo, corte, especie_id, especies(nombre), formatos(nombre)), presentaciones(descripcion, peso_bulto_kg, congelamiento)')
        .eq('skus.especie_id', Number(sku?.especie_id))
        .ilike('skus.corte', String(sku?.corte ?? '').trim())
    : await supabase
        .from('sku_presentaciones')
        .select('id, skus!inner(codigo, corte, especie_id, especies(nombre), formatos(nombre)), presentaciones(descripcion, peso_bulto_kg, congelamiento)')
        .eq('id', Number(linea.sku_presentacion_id));
  const infoSku = new Map([...(candidatosSku ?? []), ...(deDeclarados ?? [])].map((x) => {
    const s = Array.isArray(x.skus) ? x.skus[0] : x.skus;
    const pr = Array.isArray(x.presentaciones) ? x.presentaciones[0] : x.presentaciones;
    const esp = Array.isArray(s?.especies) ? s.especies[0] : s?.especies;
    const fmt = Array.isArray(s?.formatos) ? s.formatos[0] : s?.formatos;
    const kgSaco = Number(pr?.peso_bulto_kg ?? 0);
    const congela = String(pr?.congelamiento ?? '');
    //  Qué cambia respecto de lo pedido: así se ve de un vistazo si sirve.
    const difs: string[] = [];
    if (s?.codigo !== sku?.codigo) difs.push(`otro código (se pidió ${sku?.codigo ?? '—'})`);
    if (pr?.descripcion !== presentacion?.descripcion) difs.push(`otra presentación (se pidió ${presentacion?.descripcion ?? '—'})`);
    if (congela && congelaPedido && congela !== congelaPedido) {
      difs.push(`${etiquetaClave(congela).toLowerCase()} (se pidió ${etiquetaClave(congelaPedido).toLowerCase()})`);
    }
    return [Number(x.id), {
      producto: [s?.codigo, esp?.nombre, fmt?.nombre, s?.corte].filter(Boolean).join(' · '),
      presentacion: [pr?.descripcion, congela ? etiquetaClave(congela) : '',
        kgSaco ? `saco de ${kgSaco.toLocaleString('es-PE', { maximumFractionDigits: 1 })} kg` : ''].filter(Boolean).join(' · '),
      diferencia: difs.join(' · '),
      //  Un equivalente de otro corte lo dice: «183 "L-P" 2000-4000 · 3 X 7.5 KG».
      texto: String(s?.corte ?? '').trim().toLowerCase() === String(sku?.corte ?? '').trim().toLowerCase()
        ? `${s?.codigo ?? ''} · ${pr?.descripcion ?? ''}`
        : `${s?.codigo ?? ''} ${s?.corte ?? ''} · ${pr?.descripcion ?? ''}`,
      kgBulto: Number(pr?.peso_bulto_kg ?? 0) || kgPorBulto,
    }];
  }));
  const idsSku = [...new Set([Number(linea.sku_presentacion_id), ...infoSku.keys()])];

  /* Isaac (30/11): antes solo llegaban los 60 más antiguos —de la 169 había
     82 pallets libres— y el aviso de «faltan / hay» se sacaba de esos 60. */
  const lotes = await traerTodo<{
    lote_id: number; almacen_id: number; codigo_pallet: string; fecha_produccion: string;
    disponible_kg: number; fisico_bultos: number; meses_almacenado: number; sku_presentacion_id: number;
  }>((d, h) => {
    let q = supabase
      .from('v_stock_lote')
      .select('lote_id, almacen_id, codigo_pallet, fecha_produccion, disponible_kg, fisico_bultos, meses_almacenado, sku_presentacion_id')
      .in('sku_presentacion_id', idsSku)
      .gt('disponible_kg', 0);
    if (!esNacional) q = q.eq('solo_nacional_kg', 0);
    return q.order('fecha_produccion', { ascending: true }).order('lote_id').order('almacen_id').range(d, h);
  });

  const ids = [...new Set((lotes ?? []).map((l) => l.almacen_id as number))];
  const { data: almacenes } = ids.length
    ? await supabase.from('almacenes').select('id, nombre, operador').in('id', ids)
    : { data: [] as { id: number; nombre: string; operador: string | null }[] };

  const nombreAlmacen = new Map((almacenes ?? []).map((a) => [a.id as number, a.nombre as string]));
  const lugarAlmacen = new Map((almacenes ?? []).map((a) => [a.id as number, lugarDe({ nombre: a.nombre as string, operador: a.operador as string | null })]));

  const candidatos: LoteCandidato[] = (lotes ?? []).map((l) => {
    const spId = Number(l.sku_presentacion_id);
    return {
      lote_id: l.lote_id as number,
      almacen_id: l.almacen_id as number,
      codigo_pallet: l.codigo_pallet as string,
      almacen: nombreAlmacen.get(l.almacen_id as number) ?? '—',
      lugar: lugarAlmacen.get(l.almacen_id as number) ?? '—',
      fecha_produccion: String(l.fecha_produccion),
      meses: Number(l.meses_almacenado ?? 0),
      disponible_kg: Number(l.disponible_kg),
      fisico_bultos: Number(l.fisico_bultos ?? 0),
      kg_por_bulto: infoSku.get(spId)?.kgBulto ?? kgPorBulto,
      sku_presentacion_id: spId,
      sku: infoSku.get(spId)?.texto ?? '',
      equivalente: spId !== Number(linea.sku_presentacion_id),
      producto_detalle: infoSku.get(spId)?.producto ?? '',
      presentacion_detalle: infoSku.get(spId)?.presentacion ?? '',
      diferencia: infoSku.get(spId)?.diferencia ?? '',
    };
  })
    //  Primero los del SKU pedido; los equivalentes, después. Dentro de cada
    //  grupo, del más antiguo al más nuevo.
    .sort((a, b) => Number(a.equivalente) - Number(b.equivalente) || a.fecha_produccion.localeCompare(b.fecha_produccion));

  const totalDisponible = candidatos.filter((c) => !c.equivalente).reduce((s, c) => s + c.disponible_kg, 0);

  /*
   * El aviso se calcula aquí y no en la pantalla porque necesita el total
   * disponible, que la pantalla no tiene. Y se dice el número: «no hay stock»
   * no ayuda; «faltan 4 200 kg y solo hay 1 800» dice qué hacer.
   */
  /*
   * Isaac (30/11): «no hay ni un kilo» salía aunque el mismo código estuviera
   * libre en otra presentación (162 en 2 X 10 KG, cuando se pidió 3 X 7.5 KG).
   * Ahora se dice cuánto hay en las otras presentaciones y cómo apartarlo.
   */
  let enOtras = '';
  if (!conEquivalentes && faltaKg > totalDisponible) {
    const { data: hermanas } = await supabase.from('sku_presentaciones')
      .select('id, presentaciones(descripcion, congelamiento), skus(codigo, corte)')
      .in('sku_id', [Number(sp?.sku_id), ...declarados]).neq('id', Number(linea.sku_presentacion_id));
    const ids = (hermanas ?? []).map((x) => Number(x.id));
    if (ids.length) {
      let q = supabase.from('v_stock_lote').select('sku_presentacion_id, disponible_kg').in('sku_presentacion_id', ids).gt('disponible_kg', 0);
      if (!esNacional) q = q.eq('solo_nacional_kg', 0);
      const { data: otras } = await q;
      const porPres = new Map<string, number>();
      for (const o of otras ?? []) {
        const h = (hermanas ?? []).find((x) => Number(x.id) === Number(o.sku_presentacion_id));
        const pr = Array.isArray(h?.presentaciones) ? h?.presentaciones[0] : h?.presentaciones;
        const sh = Array.isArray(h?.skus) ? h?.skus[0] : h?.skus;
        //  Del equivalente declarado se dice cuál es: «183 "L-P" 2000-4000 3 X 7.5 KG placas».
        const otroSku = sh && sh.codigo !== sku?.codigo ? `el equivalente ${sh.codigo} ${sh.corte} ` : '';
        const nombre = `${otroSku}${pr?.descripcion ?? '—'} ${String(pr?.congelamiento ?? '').replace('tunel', 'túnel')}`.trim();
        porPres.set(nombre, (porPres.get(nombre) ?? 0) + Number(o.disponible_kg));
      }
      if (porPres.size) {
        enOtras = ' Del mismo código o sus equivalentes hay ' +
          [...porPres].map(([p, kg]) => `${kg.toLocaleString('es-PE', { maximumFractionDigits: 0 })} kg en ${p}`).join(' y ') +
          ': para verlos, marque «Incluir SKU equivalentes».';
      }
    }
  }

  /*
   * Isaac (01/12): con «Incluir SKU equivalentes» marcado salía «No hay ni un
   * kilo disponible de este producto» encima de un pallet equivalente libre.
   * Ahora se dice que de lo pedido no hay y cuánto hay en equivalentes, abajo.
   */
  const enEquivalentes = candidatos.filter((c) => c.equivalente).reduce((s, c) => s + c.disponible_kg, 0);
  const pedidoTexto = `${sku?.codigo ?? ''} ${presentacion?.descripcion ?? ''}${congelaPedido ? ' ' + etiquetaClave(congelaPedido).toLowerCase() : ''}`.trim();
  const kgTexto = (n: number) => n.toLocaleString('es-PE', { maximumFractionDigits: 0 });
  let aviso: string | null = null;
  if (faltaKg > 0 && totalDisponible === 0 && enEquivalentes > 0) {
    aviso = `No hay stock libre de lo pedido (${pedidoTexto}). En la lista están los SKU equivalentes: ` +
      `${kgTexto(enEquivalentes)} kg. Cada uno indica qué producto y presentación es, y en qué se diferencia de lo pedido.`;
  } else if (faltaKg > totalDisponible && enEquivalentes > 0) {
    aviso = `Faltan ${kgTexto(faltaKg)} kg y de lo pedido (${pedidoTexto}) solo hay ${kgTexto(totalDisponible)} kg, que salen primero. ` +
      `Debajo, ${kgTexto(enEquivalentes)} kg en SKU equivalentes, cada uno con su producto y presentación.`;
  } else if (faltaKg > 0 && totalDisponible === 0) {
    aviso = enOtras
      ? `No hay stock libre en ${presentacion?.descripcion ?? 'esta presentación'}.${enOtras}`
      : 'No hay ni un kilo disponible de este producto. Revise si hay reservas vencidas que se ' +
        'puedan liberar, o si está bloqueado por calidad.';
  } else if (faltaKg > totalDisponible) {
    aviso =
      `Faltan ${faltaKg.toLocaleString('es-PE', { maximumFractionDigits: 0 })} kg por cubrir y solo hay ` +
      `${totalDisponible.toLocaleString('es-PE', { maximumFractionDigits: 0 })} kg disponibles. ` +
      (enOtras ? enOtras.trim() : 'Se puede apartar lo que hay y completar cuando entre producción.');
  }

  return { candidatos, faltaKg, pedidoKg, producto, aviso };
}

/* ==========================================================================
   APARTAR TODO LO DISPONIBLE, DE UNA VEZ
   --------------------------------------------------------------------------
   Una línea casi nunca se cubre con un solo pallet: hay que ir tomando de
   varios hasta juntar las toneladas. Hacerlo de a uno son cuatro o cinco
   clics idénticos, y el resultado es siempre el mismo, porque el criterio no
   cambia: se toma del más antiguo hacia el más nuevo hasta cubrir lo que
   falta o hasta que se acabe el stock.

   Esta función hace ese recorrido de una vez. El botón de elegir uno a uno
   sigue existiendo, porque hay veces que se quiere sacar de una bodega
   concreta —la que está al lado del contenedor— y no del pallet más viejo.

   NO ES UNA TRANSACCIÓN ÚNICA, Y ESTÁ BIEN QUE NO LO SEA
   Cada pallet se aparta por separado y con sus propias validaciones. Si uno
   falla —lo bloqueó calidad hace un minuto, otro usuario se lo llevó—, los
   anteriores quedan apartados igual y el resultado dice cuántos entraron y
   cuál falló. Deshacer los buenos porque uno salió mal obligaría a repetir
   todo el trabajo por un pallet.
   ========================================================================== */

export type ResultadoLote = {
  apartados: number;
  kgApartados: number;
  faltaKg: number;
  mensaje: string;
  fallos: string[];
};

export async function apartarTodoDisponible(pedidoLineaId: number, lugar?: string): Promise<ResultadoLote> {
  const opciones = await lotesParaLinea(pedidoLineaId);
  //  Dany (01/12): si se eligió el almacén de salida, solo se aparta de ese.
  if (lugar) opciones.candidatos = opciones.candidatos.filter((c) => c.lugar === lugar);

  if (opciones.faltaKg <= 0) {
    return {
      apartados: 0, kgApartados: 0, faltaKg: 0,
      mensaje: 'Esta línea ya está cubierta por completo.',
      fallos: [],
    };
  }
  if (opciones.candidatos.length === 0) {
    return {
      apartados: 0, kgApartados: 0, faltaKg: opciones.faltaKg,
      mensaje: 'No hay ni un kilo disponible de este producto para apartar.',
      fallos: [],
    };
  }

  let porCubrir = opciones.faltaKg;
  let apartados = 0;
  let kgApartados = 0;
  const fallos: string[] = [];

  for (const lote of opciones.candidatos) {
    if (porCubrir <= 0.001) break;
    //  «Apartar todo» solo toma el SKU pedido: un equivalente se elige a mano.
    if (lote.equivalente) continue;

    // Del pallet se toma lo que falte, o todo lo que tenga si es menos.
    const kilos = Math.round(Math.min(porCubrir, lote.disponible_kg) * 10) / 10;
    if (kilos <= 0) continue;

    const r = await crearReserva({
      pedido_linea_id: pedidoLineaId,
      lote_id: lote.lote_id,
      almacen_id: lote.almacen_id,
      bultos: Math.max(1, Math.ceil(kilos / lote.kg_por_bulto)),
      peso_neto_kg: kilos,
    });

    if (r.ok) {
      apartados += 1;
      kgApartados += kilos;
      porCubrir -= kilos;
    } else {
      fallos.push(`${lote.codigo_pallet}: ${r.mensaje}`);
    }
  }

  const restante = Math.max(0, porCubrir);
  const kgTexto = kgApartados.toLocaleString('es-PE', { maximumFractionDigits: 1 });

  let mensaje: string;
  if (apartados === 0) {
    mensaje = 'No se pudo apartar de ningún pallet.';
  } else if (restante <= 0.001) {
    mensaje = `Línea cubierta al 100 %: se apartaron ${kgTexto} kg de ${apartados} pallet${apartados === 1 ? '' : 's'}.`;
  } else {
    mensaje =
      `Se apartaron ${kgTexto} kg de ${apartados} pallet${apartados === 1 ? '' : 's'}: ` +
      `es todo lo que había. Faltan ${restante.toLocaleString('es-PE', { maximumFractionDigits: 0 })} kg, ` +
      'que solo se cubren con producción nueva o liberando reservas vencidas.';
  }

  return { apartados, kgApartados, faltaKg: restante, mensaje, fallos };
}

/* ==========================================================================
   APARTAR LOS PALLETS MARCADOS, DE UNA VEZ (085)
   --------------------------------------------------------------------------
   «Observaciones ERP 4», punto 06 (Oliver): «habilitar selección múltiple de
   productos equivalentes, en disponibilidad para reserva». En el panel
   «Apartar stock» del pedido se marcan varios pallets —del SKU pedido o, con
   la casilla encendida, también equivalentes— y se apartan juntos.

   CÓMO SE REPARTE
   En el orden de la tabla (primero el SKU pedido, del más antiguo al más
   nuevo; después los equivalentes): de cada pallet se toma lo que falte o
   todo lo que tenga si es menos. Si la línea se cubre antes de llegar al
   último, los que sobran no se tocan y se dice cuáles.

   LAS MISMAS VALIDACIONES QUE DE A UNO
   Cada pallet pasa por crearReserva: saldo disponible, bloqueo de calidad,
   «Solo mercado nacional», equivalencia (misma especie y corte), tope de lo
   pedido. Se leen otra vez aquí los candidatos: lo marcado en pantalla solo
   dice QUÉ pallets; cuánto queda lo dice la base en este momento. Igual que
   «Apartar todo», no es una transacción única: si uno falla, los demás
   quedan apartados y el resultado dice cuál falló y por qué.
   ========================================================================== */
export async function apartarSeleccionados(
  pedidoLineaId: number,
  elegidos: { lote_id: number; almacen_id: number }[],
  conEquivalentes = false,
): Promise<ResultadoLote> {
  const vacio = (mensaje: string, faltaKg = 0): ResultadoLote => ({ apartados: 0, kgApartados: 0, faltaKg, mensaje, fallos: [] });

  const usuario = await obtenerUsuarioActual();
  if (!usuario) return vacio('Su sesión expiró. Vuelva a entrar.');
  if (!puedeApartarStock(usuario.rol)) {
    return vacio(`${nombreRol(usuario.rol)} no aparta stock: lo hacen ${listaDeRoles(ROLES_APARTAN_STOCK)}.`);
  }
  //  Sin repetidos, y con un tope razonable (la tabla muestra hasta 60).
  const unicos = elegidos.filter((e, i, xs) =>
    xs.findIndex((x) => x.lote_id === e.lote_id && x.almacen_id === e.almacen_id) === i).slice(0, 60);
  if (!unicos.length) return vacio('Marque al menos un pallet.');

  const opciones = await lotesParaLinea(pedidoLineaId, conEquivalentes);
  if (opciones.faltaKg <= 0.001) return vacio('Esta línea ya está cubierta por completo.');

  const marcados = new Set(unicos.map((e) => `${e.lote_id}-${e.almacen_id}`));
  //  El orden de la tabla, no el orden en que se hizo clic.
  const enOrden = opciones.candidatos.filter((c) => marcados.has(`${c.lote_id}-${c.almacen_id}`));
  const fallos: string[] = [];
  //  Lo marcado que ya no aparece entre los candidatos: alguien lo apartó o lo bloqueó mientras tanto.
  const sinSaldo = unicos.length - enOrden.length;
  if (sinSaldo > 0) {
    fallos.push(`${sinSaldo} pallet${sinSaldo === 1 ? '' : 's'} marcado${sinSaldo === 1 ? '' : 's'} ya no ${sinSaldo === 1 ? 'tiene' : 'tienen'} saldo disponible para esta línea`);
  }

  let porCubrir = opciones.faltaKg;
  let apartados = 0;
  let kgApartados = 0;
  const sobraron: string[] = [];

  for (const lote of enOrden) {
    if (porCubrir <= 0.001) { sobraron.push(lote.codigo_pallet); continue; }
    const kilos = Math.round(Math.min(porCubrir, lote.disponible_kg) * 10) / 10;
    if (kilos <= 0) continue;
    const r = await crearReserva({
      pedido_linea_id: pedidoLineaId,
      lote_id: lote.lote_id,
      almacen_id: lote.almacen_id,
      bultos: Math.max(1, Math.ceil(kilos / lote.kg_por_bulto)),
      peso_neto_kg: kilos,
      equivalente: lote.equivalente,
    });
    if (r.ok) {
      apartados += 1;
      kgApartados += kilos;
      porCubrir -= kilos;
    } else {
      fallos.push(`${lote.codigo_pallet}: ${r.mensaje}`);
    }
  }

  const restante = Math.max(0, porCubrir);
  const kgTexto = kgApartados.toLocaleString('es-PE', { maximumFractionDigits: 1 });
  let mensaje: string;
  if (apartados === 0) {
    mensaje = 'No se pudo apartar de ninguno de los pallets marcados.';
  } else if (restante <= 0.001) {
    mensaje = `Línea cubierta al 100 %: se apartaron ${kgTexto} kg de ${apartados} pallet${apartados === 1 ? '' : 's'} marcado${apartados === 1 ? '' : 's'}.`;
  } else {
    mensaje = `Se apartaron ${kgTexto} kg de ${apartados} pallet${apartados === 1 ? '' : 's'} marcado${apartados === 1 ? '' : 's'}. ` +
      `Faltan ${restante.toLocaleString('es-PE', { maximumFractionDigits: 0 })} kg: marque más pallets o use «Apartar de los N pallets».`;
  }
  if (sobraron.length) {
    mensaje += ` No hicieron falta: ${sobraron.join(', ')} (la línea ya estaba cubierta).`;
  }
  return { apartados, kgApartados, faltaKg: restante, mensaje, fallos };
}
