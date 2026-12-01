/**
 * ============================================================================
 *  DETALLE DEL PEDIDO · organizado en pestañas
 * ============================================================================
 *  La especificación del cliente pedía doce pestañas para el detalle del
 *  pedido. Aquí están, y cada una responde a una pregunta concreta que se hace
 *  el equipo comercial:
 *
 *    General        → ¿de quién es y para cuándo?
 *    Productos      → ¿qué me pidió exactamente?
 *    Disponibilidad → ¿tengo stock para cumplirlo?
 *    Reservas       → ¿qué lotes le tengo apartados?
 *    Faltantes      → ¿qué me falta conseguir?
 *    Embarques      → ¿cuándo sale?
 *    Despachos      → ¿qué ya salió?
 *    Facturas       → ¿qué documenté?
 *    Cobranza       → ¿me pagaron? (adelanto, pagos, saldo y vencidos)
 *    Rentabilidad   → ¿gané dinero?
 *    Historial      → ¿quién tocó esto y cuándo?
 *
 *  La pestaña activa viaja en la dirección web, así que se puede compartir el
 *  enlace de una pestaña concreta.
 * ============================================================================
 */
import Link from 'next/link';
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { FilaCobertura } from './Reservar';
import { CabeceraPagina, Panel, Vacio, Etiqueta, Semaforo, Barra, RejillaKpi, Kpi } from '@/components/ui/Pagina';
import { Historial } from '@/components/ui/Historial';
import { BotonesDocumento } from '@/components/ui/BotonesDocumento';
import { EsqueletoKpi, EsqueletoPestanas, EsqueletoFicha } from '@/components/ui/Esqueleto';
import { tm, num, fecha, dinero, pct, etiquetaEstado } from '@/lib/formato';
import { veCostos, puedeVender, rolPuedeVerRuta, type Rol } from '@/lib/navegacion';
import { puedeFijarRestriccionPeso, puedeApartarStock, motivoNoLiberar, nombreRol, listaDeRoles } from '@/lib/permisosVentas';
import { BotonLiberar } from '@/app/(erp)/almacenes/reservas/Liberar';
import { LiberarApartado } from './LiberarApartado';
import { PUEDEN_FACTURAR, motivoNoFacturarCiclo } from '@/lib/permisosFinanzas';
import { DocumentosApagados, puedeDescargarDocumentos } from '../../DocumentosApagados';
import { RestriccionPeso } from './RestriccionPeso';
import { SacosAlternativos } from './SacosAlternativos';
import { leerSacosAlternativos } from '@/lib/sacosAlternativos';
import { uno, campo } from '@/lib/relaciones';
import { traerTodo } from '@/lib/traerTodo';
import { equivalentesDeclarados } from '@/lib/equivalentesSku';
import { etiquetaClave } from '@/lib/etiquetas';
import { lugarDe } from '@/lib/bodegasSalida';
import { BotonFacturar } from './Facturar';
import { CicloPedido } from './CicloPedido';
import { EliminarPedido } from './EliminarPedido';
import { CambiarNumero } from './CambiarNumero';
import { motivoNoCambiarNumero } from '@/lib/numeroProforma';
import { BloqueCondiciones } from '@/components/ventas/BloqueCondiciones';
import { PanelDatosCliente } from '@/components/ventas/PanelDatosCliente';
import { totalConImpuesto, diasDePlazos } from '@/lib/condicionesVenta';
import { hoyEnLima } from '@/lib/fechas';
import { EnviarPorCorreo } from '@/components/ventas/EnviarPorCorreo';
import { PestanaPortal } from './PestanaPortal';

export const dynamic = 'force-dynamic';

export async function generateMetadata(props: PageProps<'/ventas/pedidos/[id]'>): Promise<Metadata> {
  const { id } = await props.params;
  const supabase = await crearClienteServidor();
  const { data } = await supabase
    .from('pedidos').select('numero_proforma').eq('id', Number(id)).single();
  return { title: data?.numero_proforma ?? 'Pedido' };
}

const PESTANAS = [
  { clave: 'general',        titulo: 'General' },
  { clave: 'productos',      titulo: 'Productos' },
  { clave: 'disponibilidad', titulo: 'Disponibilidad' },
  { clave: 'reservas',       titulo: 'Reservas' },
  { clave: 'faltantes',      titulo: 'Faltantes' },
  { clave: 'embarques',      titulo: 'Embarques' },
  { clave: 'despachos',      titulo: 'Despachos' },
  { clave: 'facturas',       titulo: 'Facturas' },
  { clave: 'cobranza',       titulo: 'Cobranza' },
  { clave: 'rentabilidad',   titulo: 'Rentabilidad' },
  /* Portal de clientes (COT-2026-11-253): llave de seguimiento, accesos y envíos por correo. */
  { clave: 'portal',         titulo: 'Portal del cliente' },
  { clave: 'historial',      titulo: 'Historial' },
];

/**
 * ----------------------------------------------------------------------------
 *  EL CASCARÓN
 * ----------------------------------------------------------------------------
 *  Una sola consulta —la que dice si el registro existe— y la cabecera. El
 *  resto se cuelga de un <Suspense>.
 *
 *  El reparto decide el código HTTP: Next.js empieza a enviar la respuesta al
 *  encontrar el primer <Suspense>, y una cabecera ya enviada no se puede
 *  cambiar. Si toda la página estuviera dentro de un loading.tsx, el
 *  notFound() llegaría tarde y un identificador inventado respondería 200.
 * ----------------------------------------------------------------------------
 */
/**
 * Una fila de v_pedidos_tablero.
 *
 * Todos sus valores son escalares —la vista ya aplanó las relaciones— asi que
 * se pueden pintar directamente y pasar a los formateadores sin ir casteando
 * campo por campo. Se declara aqui porque la fila viaja del cascarón al
 * cuerpo y ambos necesitan saber qué reciben.
 */
type FilaPedido = Record<string, string | number | boolean | null>;

export default async function DetallePedido(props: PageProps<'/ventas/pedidos/[id]'>) {
  const { id } = await props.params;
  const q = await props.searchParams;
  const pedidoId = Number(id);
  const pestana = (q.t as string) ?? 'general';

  const supabase = await crearClienteServidor();
  const [{ data: pedido }, usuarioCab] = await Promise.all([
    supabase.from('v_pedidos_tablero').select('*').eq('id', pedidoId).single(),
    obtenerUsuarioActual(),
  ]);
  if (!pedido) notFound();

  const puedeFacturar = PUEDEN_FACTURAR.includes((usuarioCab?.rol ?? 'consulta') as Rol);
  /* Solo de un pedido confirmado (076): el botón se apaga y dice por qué. */
  const bloqueoFacturar = motivoNoFacturarCiclo(pedido.ciclo as string);
  /* PDF, Excel y Contrato llevan precios: Almacén, Calidad y Consulta los ven apagados (076). */
  const descarga = puedeDescargarDocumentos(usuarioCab?.rol);
  // Confirmar y cancelar el pedido: lo valida Gerencia u Operaciones.
  const puedeValidar = ['gerencia', 'operaciones'].includes(usuarioCab?.rol ?? '');
  /*
   * 085 · «Eliminar pedido»: solo Gerencia. Quien vende y no es Gerencia lo ve
   * apagado, con la alternativa («Cancelar pedido»). Lo que lo impide lo dice
   * la base (problema_eliminar_pedido), con el mismo texto que al intentarlo.
   */
  const esGerencia = usuarioCab?.rol === 'gerencia';
  const [{ data: bloqueoEliminar }, { data: origenPedido }] = await Promise.all([
    esGerencia
      ? supabase.rpc('problema_eliminar_pedido', { p_pedido_id: pedidoId })
      : Promise.resolve({ data: null }),
    supabase.from('pedidos').select('cotizaciones(numero)').eq('id', pedidoId).maybeSingle(),
  ]);
  const cotizacionOrigen = (uno<Record<string, unknown>>(origenPedido?.cotizaciones)?.numero as string | undefined) ?? null;

  return (
    <>
      <CabeceraPagina
        titulo={pedido.numero_proforma as string}
        descripcion={`${pedido.cliente} · ${pedido.destino ?? 'sin destino'}`}
        volver={{ href: '/ventas/pedidos', texto: 'Volver a pedidos' }}
      >
        <Semaforo estado={pedido.semaforo as never} />
        {descarga ? (
          <>
            <BotonesDocumento
              tipo="proforma"
              id={pedidoId}
              numero={String(pedido.numero_proforma)}
            />
            {/* M7 del portal: el mismo PDF, por correo desde comex@. */}
            <EnviarPorCorreo tipo="proforma" id={pedidoId} numero={String(pedido.numero_proforma)} />
            {/* El contrato de venta con el modelo de Santa Mónica (octubre, punto 8). */}
            <Link href={`/ventas/pedidos/${pedidoId}/contrato`} className="btn btn-secundario" data-enlace="contrato">
              Contrato
            </Link>
          </>
        ) : (
          <DocumentosApagados rol={usuarioCab?.rol} contrato />
        )}
        <BotonFacturar pedidoId={pedidoId} puede={puedeFacturar} bloqueo={bloqueoFacturar} />
        <CicloPedido pedidoId={pedidoId} ciclo={String(pedido.ciclo)} puede={puedeValidar} />
        {puedeVender((usuarioCab?.rol ?? 'consulta') as Rol) && (
          <EliminarPedido
            pedidoId={pedidoId}
            numero={String(pedido.numero_proforma)}
            cotizacion={cotizacionOrigen}
            puede={esGerencia}
            bloqueo={(bloqueoEliminar as string | null) ?? null}
          />
        )}
      </CabeceraPagina>

      <Suspense fallback={<CargandoCuerpo />}>
        <CuerpoPedido pedidoId={pedidoId} pestana={pestana} pedido={pedido} />
      </Suspense>
    </>
  );
}

function CargandoCuerpo() {
  return (
    <>
      <EsqueletoKpi cantidad={5} />
      <EsqueletoPestanas cantidad={12} />
      <div className="rejilla-2">
        <EsqueletoFicha lineas={7} />
        <EsqueletoFicha lineas={6} />
      </div>
      <span className="sr-solo" role="status">Cargando el pedido…</span>
    </>
  );
}

/** Indicadores, pestañas y el contenido de la pestaña activa. */
async function CuerpoPedido({
  pedidoId,
  pestana,
  pedido,
}: {
  pedidoId: number;
  pestana: string;
  pedido: FilaPedido;
}) {
  const supabase = await crearClienteServidor();
  const usuario = await obtenerUsuarioActual();
  const puedeVerCostos = veCostos((usuario?.rol ?? 'consulta') as Rol);
  //  Misma lista que el servidor y la base (ROLES_APARTAN_STOCK, 076).
  const puedeReservar = puedeApartarStock(usuario?.rol);
  //  Quién fija la restricción de peso: la MISMA lista que usa el servidor.
  const puedeRestriccion = puedeFijarRestriccionPeso(usuario?.rol);
  //  El enlace al comprobante solo para quien puede abrir Facturación.
  const veFacturacion = rolPuedeVerRuta((usuario?.rol ?? 'consulta') as Rol, '/finanzas/facturas');
  /* Enlaces a pantallas que el rol no tiene (cotización, packing, embarque):
     se muestra el dato como texto, sin enlace. Antes Calidad pulsaba y el
     sistema la devolvía al panel con «Esa pantalla no está disponible…». */
  const ve = (ruta: string) => rolPuedeVerRuta((usuario?.rol ?? 'consulta') as Rol, ruta);

  const moneda = pedido.moneda as 'USD' | 'PEN';

  /*
   * El contacto y las cuentas se piden aparte porque el tablero es una VISTA
   * y no los incluye. Son dos consultas diminutas por clave.
   */
  const [{ data: cabecera }, { data: filasCuentas }, { data: parametros }] = await Promise.all([
    supabase
      .from('pedidos')
      /*
       * Se trae también de qué cotización nació. Se pidió expresamente en la
       * reunión: desde la cotización ya se veía el pedido, pero no al revés,
       * y quien abre una proforma necesita poder volver a la oferta que la
       * originó —es donde está la negociación—.
       */
      .select('contacto_nombre, contacto_cargo, contacto_telefono, contacto_email, cotizacion_id, peso_neto_max_kg, peso_bruto_max_kg, nota_restricciones, restricciones_en, observaciones, prioridad, tipo_cambio, tipo_cambio_fecha, tipo_cambio_fuente, tipo_cambio_clase, fecha_tentativa_despacho, fecha_solicitada, forma_pago, condicion_pago, pago_adelanto_pct, adelanto_abonado, adelanto_abonado_en, cliente_razon_social, cliente_direccion, cliente_tax_id, cliente_etiqueta_tax_id, cliente_datos_en, vendedores(nombre), clientes(razon_social, direccion, ruc_tax_id, etiqueta_tax_id, vendedores(nombre)), cotizaciones(numero, fecha, estado, observaciones, cliente_datos_en), usuarios!pedidos_restricciones_por_fkey(nombre)')
      .eq('id', pedidoId)
      .single(),
    supabase
      .from('pedido_cuentas')
      .select('cuentas_bancarias(banco, tipo, moneda, numero, cci, swift)')
      .eq('pedido_id', pedidoId),
    //  IGV y plazos por prioridad, para el bloque «Entrega y pago» (octubre, puntos 5 y 6).
    supabase.from('parametros').select('clave, valor')
      .or('clave.eq.igv_porcentaje,clave.like.plazo_dias_%'),
  ]);
  const igvPct = Number((parametros ?? []).find((p) => p.clave === 'igv_porcentaje')?.valor ?? 18);
  const plazos = diasDePlazos((parametros ?? []) as { clave: string; valor: unknown }[]);

  // `?? {}` deja el tipo en objeto vacío y TypeScript no encuentra los campos;
  // se declara lo que de verdad llega.
  const contacto = (cabecera ?? {}) as Record<string, string | null>;
  const origen = uno<Record<string, unknown>>(cabecera?.cotizaciones);

  /* La restricción de peso que el cliente comunicó a Comercial. */
  const restriccionNeto =
    cabecera?.peso_neto_max_kg == null ? null : Number(cabecera.peso_neto_max_kg);
  const restriccionBruto =
    cabecera?.peso_bruto_max_kg == null ? null : Number(cabecera.peso_bruto_max_kg);
  const quienRestriccion =
    (uno<Record<string, unknown>>(cabecera?.usuarios)?.nombre as string) ?? null;
  const tieneRestriccion =
    restriccionNeto !== null || restriccionBruto !== null || !!contacto.nota_restricciones;
  const cuentasDoc = (filasCuentas ?? [])
    .map((f) => uno<Record<string, unknown>>(f.cuentas_bancarias))
    .filter(Boolean)
    .map((c) => ({
      banco: String(c!.banco ?? ''),
      tipo: String(c!.tipo ?? ''),
      moneda: String(c!.moneda ?? ''),
      numero: String(c!.numero ?? ''),
      cci: String(c!.cci ?? ''),
      swift: String(c!.swift ?? ''),
    }))
    .sort((a, b) => Number(a.tipo === 'detraccion') - Number(b.tipo === 'detraccion'));

  /* ---- Datos de la pestaña activa (solo se pide lo que se va a mostrar) ---- */
  const [
    { data: lineas },
    { data: reservas },
    { data: embarques },
    { data: facturas },
    { data: contenedores },
    { data: rentabilidad },
  ] = await Promise.all([
    supabase
      .from('pedido_lineas')
      .select('id, cantidad_tm, precio_tm, precio_lista_tm, descuento_pct, costo_estimado_tm, orden, sacos_alternativos_kg, sku_presentaciones(id, sku_id, skus(codigo, corte, clasificacion_comercial, especies(nombre), formatos(nombre)), presentaciones(descripcion, peso_bulto_kg, congelamiento))')
      .eq('pedido_id', pedidoId).order('orden'),
    supabase
      .from('reservas')
      .select('id, pedido_linea_id, bultos, peso_neto_kg, estado, vence_el, creado_en, creado_por, motivo_liberacion, observaciones, sku_solicitado_id, sku_reservado_id, reservado:sku_presentaciones!reservas_sku_reservado_id_fkey(skus(codigo), presentaciones(descripcion)), solicitado:sku_presentaciones!reservas_sku_solicitado_id_fkey(skus(codigo), presentaciones(descripcion)), lotes(codigo_pallet, fecha_produccion), almacenes(nombre), pedido_lineas!inner(pedido_id)')
      .eq('pedido_lineas.pedido_id', pedidoId).order('creado_en', { ascending: false }),
    supabase
      .from('embarque_pedidos')
      .select('embarques(id, numero, fecha_programada, estado, booking, naviera, almacenes(nombre, operador), destinos(puerto, pais))')
      .eq('pedido_id', pedidoId),
    supabase
      .from('facturas')
      .select('id, numero, total, moneda, fecha_emision, fecha_vencimiento, estado')
      .eq('pedido_id', pedidoId).order('fecha_emision', { ascending: false }),
    /*
     * Los contenedores de ESTE pedido, numerados dentro de él: 338-1, 338-2…
     * Se pidió expresamente en la reunión, porque es la referencia que maneja
     * todo el mundo y con la que se evitan las confusiones.
     */
    supabase
      .from('v_pedido_contenedores')
      .select('*')
      .eq('pedido_id', pedidoId)
      .order('secuencia'),
    supabase
      .from('v_rentabilidad_pedido').select('*').eq('pedido_id', pedidoId).single(),
  ]);

  const avance = Number(pedido.avance_pct ?? 0);
  // Margen solo con lo que tiene costo; sin ningún costo no hay margen que mostrar.
  const sinNingunCosto = Number(rentabilidad?.venta_con_costo ?? 0) <= 0;
  const margenPct = Number(rentabilidad?.margen_con_costo_pct ?? 0);

  /*
   * LA COBRANZA DEL PEDIDO.
   * Antes las pestañas Facturas y Cobranza enseñaban la misma tabla de
   * comprobantes, y «¿me pagaron?» no tenía respuesta en la ficha: había que
   * ir a Finanzas. Ahora Cobranza muestra lo cobrado de verdad —los pagos que
   * Finanzas registró contra cada comprobante (`registrarCobranza`)— y el
   * adelanto que Comercial anotó en el pedido. Solo se consulta en esa pestaña.
   */
  const hoy = hoyEnLima();
  const vigentes = (facturas ?? []).filter((f) => f.estado !== 'anulada');

  /*
   * 082 · «Cambiar número»: lo usan quienes crean pedidos, mientras no haya un
   * comprobante emitido y vigente (lo lleva impreso). Si ya hay contrato, se
   * avisa: el contrato es una copia firmada y hay que generarlo otra vez.
   */
  const puedeCambiarNumero = puedeVender((usuario?.rol ?? 'consulta') as Rol);
  const comprobanteVigente = [...vigentes]
    .sort((a, b) => String(a.fecha_emision ?? '').localeCompare(String(b.fecha_emision ?? '')))[0]?.numero as string | undefined;
  /* 093 · Isaac (25/11): los sacos alternativos se ELIGEN entre las otras
     presentaciones activas del mismo producto («este, o este, o este»), no se
     escriben a mano. Placas o túnel (Isaac 30/11): si no es el congelamiento
     de la línea, la opción lo dice. */
  const skuIds = [...new Set((lineas ?? []).map((l) => Number(uno(l.sku_presentaciones)?.sku_id)).filter((x) => x > 0))];
  const { data: presDelSku } = pestana === 'productos' && skuIds.length
    ? await supabase.from('sku_presentaciones')
        .select('sku_id, presentaciones(descripcion, peso_bulto_kg, congelamiento)').in('sku_id', skuIds).eq('activo', true)
    : { data: [] };
  const opcionesSaco = (spLinea: unknown) => {
    const sp = uno(spLinea as never) as Record<string, unknown> | undefined;
    const propia = uno(sp?.presentaciones as never) as Record<string, unknown> | undefined;
    const porKg = new Map<number, string[]>();
    for (const x of presDelSku ?? []) {
      if (Number(x.sku_id) !== Number(sp?.sku_id)) continue;
      const p = uno(x.presentaciones as never) as Record<string, unknown> | undefined;
      const kg = Number(p?.peso_bulto_kg ?? 0);
      if (!(kg > 0) || kg === Number(propia?.peso_bulto_kg ?? 0)) continue;
      const texto = p?.congelamiento && p.congelamiento !== propia?.congelamiento
        ? `${p.descripcion} · ${etiquetaClave(String(p.congelamiento)).toLowerCase()}`
        : String(p?.descripcion ?? '');
      porKg.set(kg, [...(porKg.get(kg) ?? []), texto]);
    }
    return [...porKg].map(([kg, textos]) => ({ kg, descripcion: [...new Set(textos)].join(' / ') })).sort((a, b) => a.kg - b.kg);
  };
  /*
   * Isaac (30/11) · «No sale la información adecuada para poder comprometer».
   * La cobertura no decía cuánto hay libre de cada línea: había que abrir el
   * panel línea por línea, y si la presentación pedida no tenía stock, nada
   * decía que el mismo código sí estaba en otra presentación (2 X 10 KG).
   * Ahora cada línea trae lo libre de su presentación y de las otras.
   */
  const libreDeLinea = new Map<number, { mismo: number; otras: number; otrasTexto: string }>();
  if ((pestana === 'disponibilidad' || pestana === 'faltantes') && skuIds.length) {
    const esNacional = pedido.tipo_despacho === 'mercado_nacional';
    //  098 · También lo libre de los equivalentes declarados («Filete B» ↔ «Filete L-P»).
    const declarados = await equivalentesDeclarados(supabase, skuIds);
    const todosSku = [...new Set([...skuIds, ...[...declarados.values()].flat()])];
    const { data: hermanas } = await supabase.from('sku_presentaciones')
      .select('id, sku_id, presentaciones(descripcion, congelamiento), skus(codigo, corte)').in('sku_id', todosSku);
    const spIds = (hermanas ?? []).map((h) => Number(h.id));
    const stockLibre = spIds.length
      ? await traerTodo<{ sku_presentacion_id: number; disponible_kg: number }>((d, h) => {
          let q = supabase.from('v_stock_lote').select('sku_presentacion_id, disponible_kg')
            .in('sku_presentacion_id', spIds).gt('disponible_kg', 0);
          if (!esNacional) q = q.eq('solo_nacional_kg', 0);
          return q.order('lote_id').order('almacen_id').range(d, h);
        })
      : [];
    const librePorSp = new Map<number, number>();
    for (const s of stockLibre) {
      librePorSp.set(Number(s.sku_presentacion_id), (librePorSp.get(Number(s.sku_presentacion_id)) ?? 0) + Number(s.disponible_kg));
    }
    for (const l of lineas ?? []) {
      const sp = uno(l.sku_presentaciones);
      const eqs = declarados.get(Number(sp?.sku_id)) ?? [];
      const otras = (hermanas ?? []).filter((h) => (Number(h.sku_id) === Number(sp?.sku_id) || eqs.includes(Number(h.sku_id))) && Number(h.id) !== Number(sp?.id));
      const porPres = new Map<string, number>();
      for (const h of otras) {
        const kg = librePorSp.get(Number(h.id)) ?? 0;
        if (kg <= 0) continue;
        const pr = uno(h.presentaciones);
        //  Placas y túnel son productos distintos para Almacén: no se suman juntos.
        const otroSku = Number(h.sku_id) !== Number(sp?.sku_id) ? uno(h.skus) : null;
        const pres = (otroSku ? `equivalente ${otroSku.codigo} ${otroSku.corte} ` : '') +
          `${pr?.descripcion ?? '—'} ${etiquetaClave(pr?.congelamiento as string | undefined).toLowerCase()}`;
        porPres.set(pres, (porPres.get(pres) ?? 0) + kg);
      }
      libreDeLinea.set(Number(l.id), {
        mismo: librePorSp.get(Number(sp?.id)) ?? 0,
        otras: [...porPres.values()].reduce((a, b) => a + b, 0),
        //  Menos de 100 kg en TM se leería «0.0 TM»: va en kilos.
        otrasTexto: [...porPres].map(([p, kg]) => `${kg < 100 ? `${num(kg, 0)} kg` : `${tm(kg)} TM`} en ${p}`).join(' · '),
      });
    }
  }
  const { count: contratosGenerados } = pestana === 'general' && puedeCambiarNumero
    ? await supabase.from('contratos').select('id', { count: 'exact', head: true }).eq('pedido_id', pedidoId)
    : { count: 0 };
  const { data: pagos } = pestana === 'cobranza' && vigentes.length
    ? await supabase
        .from('cobranzas')
        .select('id, factura_id, monto, fecha, medio, referencia, usuarios!cobranzas_registrado_por_fkey(nombre)')
        .in('factura_id', vigentes.map((f) => f.id as number))
        // Un cobro anulado (070b) no es dinero recibido: no cuenta aquí.
        .eq('anulada', false)
        .order('fecha', { ascending: false })
    : { data: [] as Record<string, unknown>[] };
  const cobradoDe = (facturaId: number) =>
    (pagos ?? []).filter((c) => Number(c.factura_id) === facturaId).reduce((s, c) => s + Number(c.monto ?? 0), 0);
  const saldos = vigentes.map((f) => {
    const cobrado = cobradoDe(f.id as number);
    const saldo = Math.max(0, Math.round((Number(f.total ?? 0) - cobrado) * 100) / 100);
    const vencida = saldo > 0.01 && String(f.fecha_vencimiento ?? '') < hoy;
    const diasVencida = vencida
      ? Math.round((Date.parse(`${hoy}T12:00:00Z`) - Date.parse(`${String(f.fecha_vencimiento)}T12:00:00Z`)) / 86400000)
      : 0;
    return { f, cobrado, saldo, vencida, diasVencida };
  });
  const totalFacturado = saldos.reduce((s, x) => s + Number(x.f.total ?? 0), 0);
  const totalCobrado = saldos.reduce((s, x) => s + x.cobrado, 0);
  const totalSaldo = saldos.reduce((s, x) => s + x.saldo, 0);
  const totalVencido = saldos.filter((x) => x.vencida).reduce((s, x) => s + x.saldo, 0);
  const adelanto = cabecera?.adelanto_abonado == null ? null : Number(cabecera.adelanto_abonado);

  return (
    <>
      <RejillaKpi>
        <Kpi etiqueta="Cantidad pedida" valor={num(Number(pedido.tm_pedidas), 1)} sufijo="TM" href={`/ventas/pedidos/${pedidoId}?t=productos`} />
        <Kpi etiqueta="Reservado" valor={num(Number(pedido.tm_reservadas), 1)} sufijo="TM" tono="atencion" href={`/ventas/pedidos/${pedidoId}?t=reservas`} />
        <Kpi etiqueta="Despachado" valor={num(Number(pedido.tm_despachadas), 1)} sufijo="TM" tono="ok" href={`/ventas/pedidos/${pedidoId}?t=despachos`} />
        <Kpi
          etiqueta="Falta por cubrir"
          valor={num(Number(pedido.tm_faltantes), 1)}
          sufijo="TM"
          tono={Number(pedido.tm_faltantes) > 0 ? 'critico' : 'ok'}
          href={`/ventas/pedidos/${pedidoId}?t=faltantes`}
        />
        {puedeVerCostos && (
          <Kpi etiqueta="Valor de la venta" valor={dinero(Number(pedido.venta), moneda, 0)} tono="marca" href={`/ventas/pedidos/${pedidoId}?t=rentabilidad`} />
        )}
      </RejillaKpi>

      {/* --- Pestañas --- */}
      <nav className="pestanas no-imprimir" aria-label="Secciones del pedido">
        {PESTANAS.map((p) => (
          <Link
            key={p.clave}
            href={`/ventas/pedidos/${pedidoId}?t=${p.clave}`}
            className="pestana"
            data-activa={pestana === p.clave ? 'si' : 'no'}
          >
            {p.titulo}
          </Link>
        ))}
      </nav>

      {/* ══════ GENERAL ══════ */}
      {pestana === 'general' && (
        <div className="rejilla-2">
          <Panel titulo="Datos del pedido">
            <dl className="ficha">
              <div>
                <dt>Proforma</dt>
                <dd>
                  <span className="mono" data-numero-proforma>{pedido.numero_proforma}</span>
                  {puedeCambiarNumero && (
                    <CambiarNumero
                      pedidoId={pedidoId}
                      numero={String(pedido.numero_proforma)}
                      bloqueo={motivoNoCambiarNumero(comprobanteVigente)}
                      tieneContrato={(contratosGenerados ?? 0) > 0}
                    />
                  )}
                </dd>
              </div>
              <div><dt>Cliente</dt><dd>{pedido.cliente}</dd></div>
              <div><dt>País</dt><dd>{pedido.pais ?? '—'}</dd></div>
              <div><dt>Destino</dt><dd>{pedido.destino ?? '—'}{pedido.destino_pais ? `, ${pedido.destino_pais}` : ''}</dd></div>
              <div><dt>Incoterm</dt><dd>{pedido.incoterm}</dd></div>
              <div>
                <dt>Moneda</dt>
                <dd data-tc-origen={cabecera?.tipo_cambio_fuente ?? 'sin-dato'}>
                  {moneda} · TC {num(Number(pedido.tipo_cambio), 3)}
                  {/* De dónde salió el tipo de cambio: también en el pedido directo. */}
                  <br />
                  <small style={{ color: 'var(--tinta-3)' }}>
                    {cabecera?.tipo_cambio_fuente === 'sunat'
                      ? `SUNAT · ${cabecera.tipo_cambio_clase ?? 'venta'} · publicado el ${fecha(cabecera.tipo_cambio_fecha as string)}`
                      : cabecera?.tipo_cambio_fuente === 'manual'
                        ? `Escrito a mano${cabecera.tipo_cambio_fecha ? ` el ${fecha(cabecera.tipo_cambio_fecha as string)}` : ''}`
                        : 'Anterior al tipo de cambio automático'}
                  </small>
                </dd>
              </div>
              <div><dt>Prioridad</dt><dd><Etiqueta texto={etiquetaEstado(pedido.prioridad as string)} tono={pedido.prioridad === 'urgente' ? 'critico' : 'neutro'} /></dd></div>
              {/*
                De dónde vino. Un pedido nacido de una oferta enlaza con ella;
                uno directo lo dice, que también es información: significa que
                no hubo negociación previa y por tanto no entra en el ratio de
                conversión comercial.
              */}
              <div>
                <dt>Origen</dt>
                <dd>
                  {origen && !ve('/ventas/cotizaciones') ? (
                    <span className="mono">{String(origen.numero)}</span>
                  ) : origen ? (
                    <Link
                      href={`/ventas/cotizaciones/${cabecera?.cotizacion_id}`}
                      className="enlace-dato mono"
                    >
                      {String(origen.numero)}
                    </Link>
                  ) : (
                    <span style={{ color: 'var(--tinta-3)' }}>Pedido directo, sin cotización previa</span>
                  )}
                </dd>
              </div>
              {/*
                LAS OBSERVACIONES (octubre, punto 7). Las de la cotización pasan
                a la proforma al convertir; aquí se ven, y se dice de dónde
                vienen si coinciden con las de la oferta.
              */}
              <div data-campo="observaciones">
                <dt>Observaciones</dt>
                <dd>
                  {cabecera?.observaciones ? (
                    <>
                      {String(cabecera.observaciones)}
                      {origen?.observaciones && String(origen.observaciones).trim() === String(cabecera.observaciones).trim() && (
                        <><br /><small style={{ color: 'var(--tinta-3)' }}>De la cotización {String(origen.numero)}</small></>
                      )}
                    </>
                  ) : (
                    <span style={{ color: 'var(--tinta-3)' }}>Sin observaciones</span>
                  )}
                </dd>
              </div>
            </dl>
          </Panel>

          <Panel titulo="Estado y fechas">
            <dl className="ficha">
              <div><dt>Ciclo comercial</dt><dd><Etiqueta texto={etiquetaEstado(pedido.ciclo as string)} tono="info" /></dd></div>
              <div><dt>Cobertura de stock</dt><dd><Etiqueta texto={etiquetaEstado(pedido.cobertura as string)} tono="neutro" /></dd></div>
              <div><dt>Situación financiera</dt><dd><Etiqueta texto={etiquetaEstado(pedido.situacion as string)} tono={pedido.situacion === 'vencido' ? 'critico' : 'neutro'} /></dd></div>
              <div><dt>Solicitado</dt><dd>{fecha(pedido.fecha_solicitada as string)}</dd></div>
              <div>
                <dt>Comprometido</dt>
                <dd style={{ color: pedido.atrasado ? 'var(--critico)' : undefined }}>
                  {fecha(pedido.fecha_comprometida as string)}
                  {pedido.atrasado && <> · <strong>atrasado</strong></>}
                </dd>
              </div>
              <div>
                <dt>Avance</dt>
                <dd>
                  <Barra porcentaje={avance} tono={avance >= 100 ? 'ok' : 'atencion'} />
                  <span style={{ fontSize: '.75rem', color: 'var(--tinta-3)' }}>{avance.toFixed(1)} %</span>
                </dd>
              </div>
            </dl>
          </Panel>

          {/* ---- Entrega y pago (octubre, puntos 3 a 6), heredado de la cotización ---- */}
          {cabecera && (
            <div style={{ gridColumn: '1 / -1' }}>
              <BloqueCondiciones
                tipo="pedido"
                id={pedidoId}
                moneda={moneda}
                total={totalConImpuesto(Number(pedido.venta ?? 0), pedido.pais as string, igvPct)}
                doc={cabecera as unknown as Record<string, unknown>}
                desde={String(cabecera.fecha_solicitada ?? hoyEnLima())}
                plazos={plazos}
                hoy={hoyEnLima()}
                puedeRegistrarAbono={puedeVender((usuario?.rol ?? 'consulta') as Rol)}
                puedeVerImportes={puedeVerCostos}
              />
            </div>
          )}

          {/*
            085 · Los datos del cliente con los que se imprime la proforma
            (punto 01 de «Observaciones ERP 4»): heredados de la cotización.
            Si la ficha del cliente cambió, se avisa y se puede actualizar
            mientras no haya comprobante.
          */}
          {cabecera && (
            <PanelDatosCliente
              tipo="pedido"
              id={pedidoId}
              doc={cabecera as unknown as Record<string, unknown>}
              ficha={uno<Record<string, unknown>>(cabecera.clientes)}
              vendedor={campo(cabecera.vendedores, 'nombre', '') || null}
              vendedorFicha={campo(uno<Record<string, unknown>>(cabecera.clientes)?.vendedores, 'nombre', '') || null}
              puede={puedeVender((usuario?.rol ?? 'consulta') as Rol)}
              bloqueo={comprobanteVigente ? `Ya tiene el comprobante ${comprobanteVigente}: salió con estos datos y no se cambian por debajo.` : null}
              origen={origen?.cliente_datos_en && String(origen.cliente_datos_en) === String(cabecera.cliente_datos_en) ? String(origen.numero) : null}
            />
          )}

          {/* ---- Lo que sale impreso en la proforma ---- */}
          <Panel titulo="Dirigido a">
            {!contacto.contacto_nombre ? (
              <Vacio
                titulo="Sin contacto"
                mensaje="Esta proforma no indica a qué persona del cliente va dirigida. No es obligatorio, pero quien la reciba no sabrá para quién es."
              />
            ) : (
              <dl className="ficha">
                <div><dt>Nombre</dt><dd>{contacto.contacto_nombre as string}</dd></div>
                <div><dt>Cargo</dt><dd>{(contacto.contacto_cargo as string) ?? '—'}</dd></div>
                <div><dt>Teléfono</dt><dd className="mono">{(contacto.contacto_telefono as string) ?? '—'}</dd></div>
                <div><dt>Correo</dt><dd className="mono">{(contacto.contacto_email as string) ?? '—'}</dd></div>
              </dl>
            )}
          </Panel>

          {/*
            LA RESTRICCIÓN DE PESO DEL CLIENTE.
            Estaba en el planificador y se movió aquí: Oliver dijo que «esa
            restricción debe registrarse en el pedido, ya que no hay un
            maestro». Y un embarque puede llevar dos pedidos, así que anotarla
            allí no decía a cuál de los dos clientes pertenecía.
          */}
          <Panel titulo="Restricción de peso">
            {!tieneRestriccion ? (
              <Vacio
                titulo="Sin restricción anotada"
                mensaje="Si el cliente indicó un peso máximo por contenedor, anótelo aquí: Almacén lo verá en el planificador antes de cargar."
              />
            ) : (
              <dl className="ficha">
                <div>
                  <dt>Neto máximo</dt>
                  <dd>{restriccionNeto === null ? '—' : `${(restriccionNeto / 1000).toFixed(1)} TM`}</dd>
                </div>
                <div>
                  <dt>Bruto máximo</dt>
                  <dd>{restriccionBruto === null ? '—' : `${(restriccionBruto / 1000).toFixed(1)} TM`}</dd>
                </div>
                {contacto.nota_restricciones && (
                  <div><dt>Nota</dt><dd>{contacto.nota_restricciones as string}</dd></div>
                )}
                {contacto.restricciones_en && (
                  <div>
                    <dt>Anotada por</dt>
                    <dd>
                      {quienRestriccion ?? '—'}
                      <br />
                      <small style={{ color: 'var(--tinta-3)' }}>
                        {fecha(contacto.restricciones_en as string)}
                      </small>
                    </dd>
                  </div>
                )}
              </dl>
            )}

            <RestriccionPeso
              pedidoId={pedidoId}
              numero={String(pedido.numero_proforma)}
              netoKg={restriccionNeto}
              brutoKg={restriccionBruto}
              nota={(contacto.nota_restricciones as string) ?? null}
              puede={puedeRestriccion}
              yaSalio={['despachado', 'cerrado', 'cancelado'].includes(String(pedido.ciclo))}
            />
          </Panel>

          <Panel titulo={`Cuentas de cobro · ${cuentasDoc.length}`}>
            {cuentasDoc.length === 0 ? (
              <Vacio
                titulo="Sin cuentas"
                mensaje="La proforma saldrá sin datos de pago: el cliente tendrá que llamar para preguntar dónde deposita."
              />
            ) : (
              <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
                <table className="datos">
                  <thead>
                    <tr><th>Banco</th><th>Tipo</th><th>Número</th><th>CCI / SWIFT</th></tr>
                  </thead>
                  <tbody>
                    {cuentasDoc.map((c, i) => (
                      <tr key={i}>
                        <td>{c.banco}</td>
                        <td>
                          <Etiqueta
                            texto={c.tipo === 'detraccion' ? 'Detracción' : c.moneda}
                            tono={c.tipo === 'detraccion' ? 'atencion' : 'neutro'}
                          />
                        </td>
                        <td className="mono" style={{ fontSize: '.78rem' }}>{c.numero}</td>
                        <td className="mono" style={{ fontSize: '.7rem', color: 'var(--tinta-3)' }}>
                          {[c.cci, c.swift].filter(Boolean).join(' · ') || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {/* ══════ PRODUCTOS ══════ */}
      {pestana === 'productos' && (
        <Panel titulo={`${(lineas ?? []).length} líneas de producto`}>
          <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
            <table className="datos">
              <thead>
                <tr>
                  <th>SKU</th><th>Producto</th><th>Presentación</th><th>Sacos alternativos</th>
                  <th className="num">Cantidad</th>
                  {puedeVerCostos && <><th className="num">Precio lista</th><th className="num">Descuento</th><th className="num">Precio</th><th className="num">Venta</th><th className="num">Costo est. US$/TM</th></>}
                </tr>
              </thead>
              <tbody>
                {(lineas ?? []).map((l) => {
                  const sp = uno(l.sku_presentaciones);
                  const sku = uno(sp?.skus);
                  const venta = Number(l.cantidad_tm) * Number(l.precio_tm) * (1 - Number(l.descuento_pct) / 100);
                  return (
                    <tr key={l.id as number}>
                      <td className="mono">{campo(sku, 'codigo')}</td>
                      <td>
                        {campo(sku?.especies, 'nombre')} · {campo(sku?.formatos, 'nombre')}
                        <br />
                        <span style={{ color: 'var(--tinta-3)', fontSize: '.74rem' }}>{campo(sku, 'corte')}</span>
                      </td>
                      <td className="mono">{campo(sp?.presentaciones, 'descripcion')}</td>
                      <td>
                        {/* 093 · Otros sacos que el cliente acepta: la proforma dirá «BAGS OF 20 KG/28 KG». */}
                        <SacosAlternativos
                          pedidoId={pedidoId}
                          lineaId={Number(l.id)}
                          sacoKg={Number(uno(sp?.presentaciones)?.peso_bulto_kg ?? 0)}
                          alternativos={leerSacosAlternativos(l.sacos_alternativos_kg)}
                          opciones={opcionesSaco(l.sku_presentaciones)}
                          puede={puedeRestriccion && !['despachado', 'cerrado', 'cancelado'].includes(String(pedido.ciclo))}
                        />
                      </td>
                      <td className="num">{num(l.cantidad_tm, 3)} TM</td>
                      {puedeVerCostos && (
                        <>
                          <td className="num">{num(l.precio_lista_tm, 2)}</td>
                          <td className="num">{Number(l.descuento_pct) > 0 ? pct(l.descuento_pct) : '—'}</td>
                          <td className="num">{num(l.precio_tm, 2)}</td>
                          <td className="num"><strong>{dinero(venta, moneda, 0)}</strong></td>
                          {/* El costo vigente al vender (067); si no había, se dice. */}
                          <td className="num" data-costo-estimado={Number(l.costo_estimado_tm ?? 0) > 0 ? Number(l.costo_estimado_tm) : 'sin-costo'}>
                            {Number(l.costo_estimado_tm ?? 0) > 0
                              ? num(Number(l.costo_estimado_tm), 2)
                              : <Etiqueta texto="Sin costo estimado" tono="atencion" />}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {puedeVerCostos && (lineas ?? []).some((l) => !(Number(l.costo_estimado_tm ?? 0) > 0)) && (
            <p className="pie-explicativo" style={{ padding: '0 1rem 1rem' }}>
              <strong>Sin costo estimado</strong>: cuando se registró la línea, Finanzas › Costos no tenía
              costo vigente para ese producto, o el pedido es anterior a que el costo se tomara solo.
              Esa línea no entra en el margen estimado de Rentabilidad.
            </p>
          )}
        </Panel>
      )}

      {/* ══════ RESERVAS ══════ */}
      {pestana === 'reservas' && (
        <Panel titulo={`${(reservas ?? []).length} reservas registradas`}>
          {puedeReservar && (() => {
            //  Lo que esta persona puede soltar de una vez: activas y suyas (o todas si es Gerencia u Operaciones).
            const sueltas = (reservas ?? []).filter((r) => r.estado === 'activa' &&
              !motivoNoLiberar(usuario?.rol, usuario?.id, (r.creado_por as string | null) ?? null));
            const activas = (reservas ?? []).filter((r) => r.estado === 'activa');
            if (!activas.length) return null;
            return (
              <LiberarApartado
                pedidoId={pedidoId}
                activas={sueltas.length}
                tm={tm(sueltas.reduce((t, r) => t + Number(r.peso_neto_kg ?? 0), 0))}
                bloqueo={sueltas.length ? null : 'Lo apartado de este pedido lo apartó otra persona: solo Gerencia u Operaciones pueden liberarlo.'}
              />
            );
          })()}
          {(reservas ?? []).length === 0 ? (
            <Vacio titulo="Sin reservas" mensaje="Este pedido todavía no tiene producto apartado." />
          ) : (
            <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
              <table className="datos">
                <thead>
                  <tr>
                    <th>Estado</th><th>Lote</th><th>SKU apartado</th><th>Almacén</th>
                    <th className="num">Bultos</th><th className="num">Peso</th>
                    <th className="num">Vence</th><th>Observación</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {(reservas ?? []).map((r) => {
                    const est = r.estado as string;
                    const tono = est === 'consumida' ? 'ok'
                      : est === 'activa' || est === 'en_preparacion' ? 'info'
                      : 'critico';
                    return (
                      <tr key={r.id as number}>
                        <td><Etiqueta texto={etiquetaEstado(est)} tono={tono} /></td>
                        <td className="mono">
                          {campo(r.lotes, 'codigo_pallet')}
                          <br />
                          <span style={{ color: 'var(--tinta-3)', fontSize: '.7rem' }}>
                            prod. {fecha(campo(r.lotes, 'fecha_produccion', ''))}
                          </span>
                        </td>
                        {/* SKU pedido y SKU apartado (octubre, punto 10). */}
                        <td style={{ fontSize: '.74rem' }} data-sku-equivalente={r.sku_solicitado_id !== r.sku_reservado_id ? 'si' : 'no'}>
                          {campo(uno<Record<string, unknown>>(r.reservado)?.skus, 'codigo')} · {campo(uno<Record<string, unknown>>(r.reservado)?.presentaciones, 'descripcion')}
                          {r.sku_solicitado_id !== r.sku_reservado_id && (
                            <>
                              <br />
                              <span className="pill pill-atencion">Equivalente</span>{' '}
                              <span style={{ color: 'var(--tinta-3)' }}>
                                se pidió {campo(uno<Record<string, unknown>>(r.solicitado)?.skus, 'codigo')} · {campo(uno<Record<string, unknown>>(r.solicitado)?.presentaciones, 'descripcion')}
                              </span>
                            </>
                          )}
                        </td>
                        <td>{campo(r.almacenes, 'nombre')}</td>
                        <td className="num">{num(r.bultos)}</td>
                        <td className="num">{tm(r.peso_neto_kg)} TM</td>
                        <td className="num">{r.vence_el ? fecha(r.vence_el as string) : '—'}</td>
                        <td style={{ fontSize: '.76rem', color: 'var(--tinta-3)' }}>
                          {(r.motivo_liberacion as string) ?? '—'}
                        </td>
                        {/* Dany (01/12): descomprometer desde el propio pedido, reserva por reserva. */}
                        <td>
                          {(est === 'activa' || est === 'en_preparacion') && puedeReservar && (
                            <BotonLiberar
                              reservaId={r.id as number}
                              etiqueta={`${tm(Number(r.peso_neto_kg))} TM de ${campo(r.lotes, 'codigo_pallet')}`}
                              bloqueo={motivoNoLiberar(usuario?.rol, usuario?.id, (r.creado_por as string | null) ?? null)}
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="pie-explicativo" style={{ padding: '0 1rem 1rem' }}>
            Cada reserva apunta a un <strong>lote concreto en una bodega concreta</strong>, no a
            &laquo;producto en general&raquo;. Por eso el sistema puede garantizar que lo reservado
            existe físicamente, y por eso una reserva vencida libera stock real.
          </p>
        </Panel>
      )}

      {/* ══════ DISPONIBILIDAD y FALTANTES ══════ */}
      {(pestana === 'disponibilidad' || pestana === 'faltantes') && (
        <Panel titulo={pestana === 'faltantes' ? 'Lo que falta conseguir' : 'Cobertura de cada línea'}>
          <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
            <table className="datos">
              <thead>
                <tr>
                  <th>SKU</th><th>Producto</th>
                  <th className="num">Pedido</th><th className="num">Reservado</th><th className="num">Falta</th>
                  <th className="num" title="Stock sin apartar ni bloquear, en todos los almacenes">Libre en stock</th>
                  <th className="num">Cobertura</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {(lineas ?? []).map((l) => {
                  const sp = uno(l.sku_presentaciones);
                  const sku = uno(sp?.skus);
                  const libre = libreDeLinea.get(Number(l.id));
                  /*
                   * Solo las reservas DE ESTA LÍNEA. Antes se sumaban todas las
                   * del pedido en cada fila, así que un pedido de tres líneas
                   * mostraba las tres cubiertas en cuanto se apartaba una.
                   */
                  const reservadoKg = (reservas ?? [])
                    .filter((r) => Number(r.pedido_linea_id) === Number(l.id))
                    .filter((r) => ['activa', 'en_preparacion', 'consumida'].includes(r.estado as string))
                    .reduce((s, r) => s + Number(r.peso_neto_kg ?? 0), 0);
                  const pedidoKg = Number(l.cantidad_tm) * 1000;
                  const cubierto = Math.min(100, (reservadoKg / (pedidoKg || 1)) * 100);
                  const falta = Math.max(0, pedidoKg - reservadoKg) / 1000;
                  if (pestana === 'faltantes' && falta <= 0) return null;
                  /*
                   * Las celdas se arman aquí, en el servidor, y se le pasan a
                   * la fila. La fila es un componente de navegador porque tiene
                   * que abrir y cerrar el panel; los datos, en cambio, no
                   * necesitan viajar al navegador para pintarse.
                   */
                  const celdas = (
                    <>
                      <td className="mono">{campo(sku, 'codigo')}</td>
                      {/* Isaac y Cathy (30/11): el producto completo, para saber qué separar y que Almacén atienda. */}
                      <td data-celda="producto" style={{ minWidth: '17rem' }}>
                        <strong>{campo(sku?.especies, 'nombre')} · {campo(sku?.formatos, 'nombre')} · {campo(sku, 'corte')}</strong>
                        <small style={{ display: 'block', fontSize: '.74rem' }}>
                          {campo(sp?.presentaciones, 'descripcion')} · {etiquetaClave(campo(sp?.presentaciones, 'congelamiento'))}
                          {' · '}saco de {num(Number(uno(sp?.presentaciones)?.peso_bulto_kg ?? 0), Number(uno(sp?.presentaciones)?.peso_bulto_kg ?? 0) % 1 ? 1 : 0)} kg
                        </small>
                        {campo(sku, 'clasificacion_comercial') !== '—' && (
                          <small style={{ display: 'block', fontSize: '.7rem', color: 'var(--tinta-3)' }}>
                            Familia {campo(sku, 'clasificacion_comercial')}
                          </small>
                        )}
                      </td>
                      <td className="num">{num(l.cantidad_tm, 1)} TM</td>
                      <td className="num">{tm(reservadoKg)} TM</td>
                      <td className="num">
                        {falta > 0 ? <strong style={{ color: 'var(--atencion)' }}>{num(falta, 1)} TM</strong> : '—'}
                      </td>
                      <td className="num" data-celda="libre">
                        {tm(libre?.mismo ?? 0)} TM
                        {libre && libre.otras > 0 && (
                          //  Hace salto de línea: en una sola línea ensanchaba la tabla y el panel de apartar se salía por la derecha.
                          <small style={{ display: 'block', fontSize: '.68rem', color: 'var(--tinta-3)', whiteSpace: 'normal', maxWidth: '15rem', marginLeft: 'auto' }}
                                 title="Mismo código en otra presentación: se apartan con «Incluir SKU equivalentes»">
                            + {libre.otrasTexto}
                          </small>
                        )}
                      </td>
                      <td className="num" style={{ minWidth: '5rem' }}>
                        <Barra porcentaje={cubierto} tono={cubierto >= 100 ? 'ok' : 'atencion'} />
                      </td>
                    </>
                  );

                  return (
                    <FilaCobertura
                      key={l.id as number}
                      pedidoLineaId={l.id as number}
                      producto={`${campo(sku, 'codigo')} · ${campo(sku?.especies, 'nombre')} · ${campo(sku?.formatos, 'nombre')} · ${campo(sku, 'corte')} · ${campo(sp?.presentaciones, 'descripcion')} ${etiquetaClave(campo(sp?.presentaciones, 'congelamiento'))}`}
                      puede={puedeReservar && falta > 0}
                      columnas={8}
                      celdas={celdas}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* ══════ EMBARQUES Y CONTENEDORES ══════ */}
      {pestana === 'embarques' && (
        <>
          {/*
            LOS CONTENEDORES, NUMERADOS DENTRO DE LA PROFORMA.
            Es lo que se pidió: «el 338 segundo contenedor, 338 tercer
            contenedor». El código propio del packing —PL POT405— se mantiene
            porque es el que va en los documentos; lo que se añade es la
            referencia con la que habla todo el mundo.
          */}
          {(contenedores ?? []).length > 0 && (
            <Panel
              titulo={`${(contenedores ?? []).length} contenedor${(contenedores ?? []).length === 1 ? '' : 'es'} de esta proforma`}
              className="mb-espacio"
            >
              <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
                <table className="datos">
                  <thead>
                    <tr>
                      <th>Referencia</th>
                      <th>Packing</th>
                      <th>Contenedor</th>
                      <th className="num">Bultos</th>
                      <th className="num">TM</th>
                      <th className="num">Salida</th>
                      <th>Despacho</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(contenedores ?? []).map((c) => (
                      <tr key={c.packing_list_id as number}>
                        <td className="mono">
                          <strong>{c.referencia as string}</strong>
                          <br />
                          <span style={{ color: 'var(--tinta-3)', fontSize: '.68rem' }}>
                            contenedor {c.secuencia as number} de {c.total_contenedores as number}
                          </span>
                        </td>
                        <td className="mono">
                          {ve('/logistica/packing') ? (
                            <Link href={`/logistica/packing/${c.packing_list_id}`} className="enlace-dato">
                              {c.packing_codigo as string}
                            </Link>
                          ) : (
                            <span>{c.packing_codigo as string}</span>
                          )}
                          {/*
                            Si el contenedor lleva otra proforma dentro, hay que
                            decirlo: sus bultos y sus toneladas son los del
                            contenedor entero, no solo los de este pedido.
                          */}
                          {Number(c.proformas_dentro) > 1 && (
                            <>
                              <br />
                              <span style={{ color: 'var(--atencion)', fontSize: '.68rem' }}>
                                comparte con otra proforma
                              </span>
                            </>
                          )}
                        </td>
                        <td className="mono" style={{ fontSize: '.76rem' }}>
                          {(c.contenedor as string) ?? '—'}
                        </td>
                        <td className="num">{num(c.bultos as number)}</td>
                        <td className="num">{num(c.tm as number, 2)} TM</td>
                        <td className="num" style={{ fontSize: '.76rem' }}>
                          {fecha((c.fecha_salida ?? c.fecha_programada) as string)}
                        </td>
                        <td className="mono" style={{ fontSize: '.76rem' }}>
                          {c.despacho ? (c.despacho as string) : <span style={{ color: 'var(--tinta-3)' }}>sin despachar</span>}
                        </td>
                        <td>
                          <Etiqueta
                            texto={etiquetaEstado(c.estado_packing as string)}
                            tono={c.estado_packing === 'cerrado' ? 'ok' : 'atencion'}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="pie-explicativo">
                La <strong>referencia</strong> numera el contenedor dentro de esta proforma, que es
                como se le nombra en el almacén y con el cliente. El código del packing
                (<span className="mono">PL POT…</span>) es su identificador propio y es el que va en
                los documentos.
                {(contenedores ?? []).some((c) => Number(c.proformas_dentro) > 1) && (
                  <>
                    <br /><br />
                    Los bultos y las toneladas son los del <strong>contenedor completo</strong>. Los
                    marcados comparten espacio con otra proforma, así que no todo lo que va dentro
                    es de este pedido.
                  </>
                )}
              </p>
            </Panel>
          )}

        <Panel titulo={`${(embarques ?? []).length} embarques asociados`}>
          {(embarques ?? []).length === 0 ? (
            <Vacio titulo="Sin embarques" mensaje="Este pedido aún no está programado en ningún embarque." />
          ) : (
            <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
              <table className="datos">
                <thead>
                  <tr><th>Embarque</th><th>Fecha</th><th>Almacén</th><th>Destino</th><th>Booking</th><th>Naviera</th><th>Estado</th></tr>
                </thead>
                <tbody>
                  {(embarques ?? []).map((e, i) => {
                    const emb = uno(e.embarques);
                    if (!emb) return null;
                    return (
                      <tr key={i}>
                        <td>
                          {ve('/logistica/embarques') ? (
                            <Link href={`/logistica/embarques/${emb.id}`} className="enlace-dato">
                              {emb.numero as string}
                            </Link>
                          ) : (
                            <span>{emb.numero as string}</span>
                          )}
                        </td>
                        <td className="mono">{fecha(emb.fecha_programada as string)}</td>
                        <td>{lugarDe({ nombre: campo(emb.almacenes, 'nombre'), operador: campo(emb.almacenes, 'operador', '') || null })}</td>
                        <td>{campo(emb.destinos, 'puerto')}</td>
                        <td className="mono">{(emb.booking as string) ?? '—'}</td>
                        <td>{(emb.naviera as string) ?? '—'}</td>
                        <td><Etiqueta texto={etiquetaEstado(emb.estado as string)} tono="info" /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        </>
      )}

      {/* ══════ FACTURAS: lo que se documentó ══════ */}
      {pestana === 'facturas' && (
        <Panel titulo={`${(facturas ?? []).length} documentos emitidos`}>
          {(facturas ?? []).length === 0 ? (
            <Vacio titulo="Sin facturas" mensaje="Este pedido todavía no se ha facturado." />
          ) : (
            <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
              <table className="datos" data-tabla="facturas">
                <thead>
                  <tr><th>Documento</th><th>Emisión</th><th>Vencimiento</th><th className="num">Total</th><th>Estado</th></tr>
                </thead>
                <tbody>
                  {(facturas ?? []).map((f) => (
                    <tr key={f.id as number}>
                      <td className="mono">
                        {veFacturacion
                          ? <Link href={`/finanzas/facturas/${f.id}`} className="enlace-dato">{f.numero}</Link>
                          : f.numero}
                      </td>
                      <td className="mono">{fecha(f.fecha_emision as string)}</td>
                      <td className="mono">{fecha(f.fecha_vencimiento as string)}</td>
                      <td className="num">{dinero(f.total, f.moneda as 'USD' | 'PEN', 2)}</td>
                      <td>
                        <Etiqueta
                          texto={etiquetaEstado(f.estado as string)}
                          tono={f.estado === 'cobrada' ? 'ok' : f.estado === 'vencida' ? 'critico' : 'atencion'}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {/* ══════ COBRANZA: lo que de verdad se cobró ══════ */}
      {pestana === 'cobranza' && (
        vigentes.length === 0 && adelanto === null ? (
          <Panel titulo="Cobranza">
            <Vacio
              titulo="Sin cobros"
              mensaje="Este pedido no tiene comprobantes emitidos ni adelanto registrado: todavía no hay nada cobrado ni por cobrar."
            />
          </Panel>
        ) : (
          <div data-bloque="cobranza">
            <RejillaKpi>
              <Kpi etiqueta="Facturado" valor={dinero(totalFacturado, moneda, 2)} nota={`${vigentes.length} comprobante${vigentes.length === 1 ? '' : 's'}`} />
              <Kpi etiqueta="Cobrado" valor={dinero(totalCobrado, moneda, 2)} tono="ok" nota={`${(pagos ?? []).length} pago${(pagos ?? []).length === 1 ? '' : 's'} registrado${(pagos ?? []).length === 1 ? '' : 's'}`} />
              <Kpi etiqueta="Saldo por cobrar" valor={dinero(totalSaldo, moneda, 2)} tono={totalSaldo > 0.01 ? 'atencion' : 'ok'} />
              <Kpi etiqueta="Vencido" valor={dinero(totalVencido, moneda, 2)} tono={totalVencido > 0.01 ? 'critico' : 'ok'}
                   nota={totalVencido > 0.01 ? 'Pasó su fecha de vencimiento' : 'Nada vencido'} />
              <Kpi etiqueta="Adelanto registrado" valor={adelanto === null ? '—' : dinero(adelanto, moneda, 2)}
                   nota={adelanto === null ? 'Sin adelanto anotado' : `Abonado el ${fecha(cabecera?.adelanto_abonado_en as string)}`} />
            </RejillaKpi>

            <Panel titulo={`Pagos registrados · ${(pagos ?? []).length}`} className="mb-espacio">
              {(pagos ?? []).length === 0 ? (
                <Vacio
                  titulo="Sin pagos registrados"
                  mensaje={vigentes.length
                    ? 'Todavía no se registró ningún pago contra los comprobantes de este pedido. Los pagos los registra Finanzas desde el comprobante.'
                    : 'El pedido aún no tiene comprobantes: los pagos se registran contra la factura cuando se emite.'}
                />
              ) : (
                <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
                  <table className="datos" data-tabla="pagos">
                    <thead>
                      <tr><th>Fecha</th><th>Comprobante</th><th>Medio</th><th>Referencia</th><th>Registró</th><th className="num">Monto</th></tr>
                    </thead>
                    <tbody>
                      {(pagos ?? []).map((c) => {
                        const fac = vigentes.find((f) => Number(f.id) === Number(c.factura_id));
                        return (
                          <tr key={c.id as number}>
                            <td className="mono">{fecha(c.fecha as string)}</td>
                            <td className="mono">{String(fac?.numero ?? '—')}</td>
                            <td>{(c.medio as string) || '—'}</td>
                            <td className="mono">{(c.referencia as string) || '—'}</td>
                            <td>{campo(c.usuarios, 'nombre')}</td>
                            <td className="num"><strong>{dinero(Number(c.monto), (fac?.moneda as 'USD' | 'PEN') ?? moneda, 2)}</strong></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            {vigentes.length > 0 && (
              <Panel titulo="Saldo de cada comprobante" className="mb-espacio">
                <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
                  <table className="datos" data-tabla="saldos">
                    <thead>
                      <tr><th>Documento</th><th>Vence</th><th className="num">Total</th><th className="num">Cobrado</th><th className="num">Saldo</th><th>Situación</th></tr>
                    </thead>
                    <tbody>
                      {saldos.map(({ f, cobrado, saldo, vencida, diasVencida }) => (
                        <tr key={f.id as number}>
                          <td className="mono">
                            {veFacturacion
                              ? <Link href={`/finanzas/facturas/${f.id}`} className="enlace-dato">{f.numero}</Link>
                              : f.numero}
                          </td>
                          <td className="mono" style={{ color: vencida ? 'var(--critico)' : undefined }}>{fecha(f.fecha_vencimiento as string)}</td>
                          <td className="num">{dinero(f.total, f.moneda as 'USD' | 'PEN', 2)}</td>
                          <td className="num">{dinero(cobrado, f.moneda as 'USD' | 'PEN', 2)}</td>
                          <td className="num"><strong>{dinero(saldo, f.moneda as 'USD' | 'PEN', 2)}</strong></td>
                          <td>
                            <Etiqueta
                              texto={saldo <= 0.01 ? 'Cobrada' : vencida ? `Vencida hace ${diasVencida} d` : cobrado > 0 ? 'Parcialmente cobrada' : 'Por cobrar'}
                              tono={saldo <= 0.01 ? 'ok' : vencida ? 'critico' : 'atencion'}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            )}

            <p className="pie-explicativo">
              <strong>Cobrado</strong> son los pagos que Finanzas registró contra cada comprobante.
              El <strong>adelanto registrado</strong> es lo que Comercial anotó que el cliente depositó
              (pestaña General, bloque Entrega y pago); se muestra aparte y no se suma a lo cobrado,
              para no contarlo dos veces cuando Finanzas lo aplica a la factura.
            </p>
          </div>
        )
      )}

      {/* ══════ DESPACHOS ══════ */}
      {pestana === 'despachos' && (
        <Panel titulo="Despachos realizados">
          <Vacio
            titulo={Number(pedido.tm_despachadas) > 0 ? `${num(Number(pedido.tm_despachadas), 1)} TM despachadas` : 'Sin despachos'}
            mensaje="El detalle por contenedor está en la pestaña Embarques y en el módulo de Logística."
          />
        </Panel>
      )}

      {/* ══════ RENTABILIDAD ══════ */}
      {pestana === 'rentabilidad' && (
        puedeVerCostos ? (
          <div className="rejilla-2">
            <Panel titulo="Resultado del pedido">
              <dl className="ficha">
                {/*
                  TODO este bloque va en dólares, incluso si la proforma está en
                  soles. El costo de un lote se registra en dólares al entrar a
                  cámara, así que restarle una venta en soles daría un margen sin
                  sentido. Debajo se indica el importe original.
                */}
                <div><dt>Venta</dt><dd>{dinero(rentabilidad?.venta, 'USD', 2)}</dd></div>
                <div><dt>Costo estimado</dt><dd>{dinero(rentabilidad?.costo_estimado, 'USD', 2)}</dd></div>
                <div><dt>Costo real de los lotes despachados</dt><dd>{dinero(rentabilidad?.costo_real, 'USD', 2)}</dd></div>
                {/*
                  El margen se calcula SOLO con las líneas que tienen costo
                  (migración 071). Antes una línea sin costo contaba como 100 %
                  de margen y el pedido parecía mucho más rentable de lo que era.
                */}
                <div>
                  <dt>Margen</dt>
                  <dd>
                    {sinNingunCosto
                      ? <Etiqueta texto="Sin costo" tono="atencion" />
                      : <strong>{dinero(rentabilidad?.margen_con_costo, 'USD', 2)}</strong>}
                  </dd>
                </div>
                {Number(rentabilidad?.venta_sin_costo ?? 0) > 0 && (
                  <div data-aviso="venta-sin-costo">
                    <dt>Venta sin costo, fuera del margen</dt>
                    <dd>
                      {dinero(rentabilidad?.venta_sin_costo, 'USD', 2)} · {num(Number(rentabilidad?.tm_sin_costo ?? 0), 2)} TM
                      <br />
                      <small style={{ color: 'var(--atencion)' }}>
                        {Number(rentabilidad?.lineas_sin_costo ?? 0)} línea(s) sin costo estimado ni costo real: cargue el costo para que cuenten.
                      </small>
                    </dd>
                  </div>
                )}
                {moneda !== 'USD' && (
                  <div>
                    <dt>Venta según la proforma</dt>
                    <dd>
                      {dinero(rentabilidad?.venta_documento, moneda, 2)}
                      <br />
                      <small style={{ color: 'var(--tinta-3)' }}>
                        convertida a {dinero(rentabilidad?.venta, 'USD', 2)} con el tipo de cambio
                        del pedido ({num(Number(rentabilidad?.tipo_cambio ?? 0), 3)})
                      </small>
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Margen %</dt>
                  <dd>
                    {sinNingunCosto ? '—' : (
                      <>
                        <strong style={{ color: margenPct < 8 ? 'var(--critico)' : 'var(--ok)' }}>
                          {pct(margenPct)}
                        </strong>
                        {margenPct < 8 && <> · <Etiqueta texto="Margen bajo" tono="critico" /></>}
                      </>
                    )}
                  </dd>
                </div>
              </dl>
            </Panel>
            <Panel titulo="Cómo se calcula">
              <p className="pie-explicativo" style={{ padding: '1rem' }}>
                El <strong>costo estimado</strong> es el que se previó al vender. El <strong>costo real</strong> sale
                del costo promedio de los lotes que efectivamente se cargaron en el contenedor. La diferencia entre
                ambos indica si el producto que salió era más caro o más barato de lo que se supuso al cotizar —
                información que hoy no existe en el Excel.
              </p>
            </Panel>
          </div>
        ) : (
          <Panel titulo="Rentabilidad">
            {/* Con el nombre del rol y quién sí puede (los roles de veCostos). */}
            <Vacio
              titulo="Sin acceso"
              mensaje={`${nombreRol(usuario?.rol)} no consulta costos ni márgenes. Solo ${listaDeRoles(['gerencia', 'operaciones', 'comercial'])} pueden verlos.`}
            />
          </Panel>
        )
      )}

      {/* ══════ PORTAL DEL CLIENTE ══════ */}
      {pestana === 'portal' && (
        <PestanaPortal pedidoId={pedidoId} numero={String(pedido.numero_proforma)} rol={(usuario?.rol ?? 'consulta') as Rol} />
      )}

      {/* ══════ HISTORIAL ══════ */}
      {pestana === 'historial' && (
        <Panel titulo="Todo lo que le pasó a este pedido">
          <Historial entidad="pedidos" entidadId={pedidoId} />
        </Panel>
      )}
    </>
  );
}
