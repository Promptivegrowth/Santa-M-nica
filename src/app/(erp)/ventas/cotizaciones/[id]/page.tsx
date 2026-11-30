/**
 * ============================================================================
 *  FICHA DE LA COTIZACIÓN
 * ============================================================================
 *  El detalle completo de una oferta: qué se ofreció, a qué precio, con qué
 *  descuento, y qué pasó después.
 *
 *  Lo importante de esta pantalla es que está CONECTADA: desde aquí se llega
 *  al cliente, al pedido que generó (si lo generó) y a la trazabilidad de cada
 *  producto ofertado. Un documento suelto no sirve de nada; lo que sirve es
 *  poder seguir el hilo.
 * ============================================================================
 */
import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { CabeceraPagina, Panel, Vacio, Etiqueta } from '@/components/ui/Pagina';
import { Historial } from '@/components/ui/Historial';
import { EsqueletoTabla, EsqueletoFicha } from '@/components/ui/Esqueleto';
import { AccionesFicha } from './AccionesFicha';
import { aprobacionObligatoria } from '../acciones';
import { BotonesDocumento } from '@/components/ui/BotonesDocumento';
import { EnviarPorCorreo } from '@/components/ventas/EnviarPorCorreo';
import { EnviosDocumento } from '@/components/ventas/EnviosDocumento';
import { Icono } from '@/components/estructura/Icono';
import { fecha, fechaHora, num, dinero, pct, etiquetaEstado, diasDesdeHoy } from '@/lib/formato';
import { veCostos, puedeVender, type Rol } from '@/lib/navegacion';
import { ROLES_RECHAZAN_COTIZACION, motivoNoEliminarCotizacion, validezVencida, mensajeValidezVencida, puedeCotizar } from '@/lib/permisosVentas';
import { DocumentosApagados, puedeDescargarDocumentos } from '../../DocumentosApagados';
import { uno, campo } from '@/lib/relaciones';
import { leerSacosAlternativos } from '@/lib/sacosAlternativos';
import { etiquetaClave } from '@/lib/etiquetas';
import { BloqueCondiciones } from '@/components/ventas/BloqueCondiciones';
import { PanelDatosCliente } from '@/components/ventas/PanelDatosCliente';
import { totalConImpuesto, diasDePlazos } from '@/lib/condicionesVenta';
import { hoyEnLima, desplazarDias } from '@/lib/fechas';

export const dynamic = 'force-dynamic';

/**
 * Las cuentas de cobro que este documento imprime.
 *
 * Se leen a través de la tabla puente y no del maestro: si una cuenta se dio
 * de baja después, el documento la sigue mostrando, que es lo correcto —decía
 * esa cuenta el día que salió—.
 */
async function cuentasDelDocumento(
  supabase: Awaited<ReturnType<typeof crearClienteServidor>>,
  tabla: 'cotizacion_cuentas' | 'pedido_cuentas',
  columna: 'cotizacion_id' | 'pedido_id',
  id: number
) {
  const { data } = await supabase
    .from(tabla)
    .select('cuentas_bancarias(banco, tipo, moneda, numero, cci, swift)')
    .eq(columna, id);

  return (data ?? [])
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
}


export async function generateMetadata(
  props: PageProps<'/ventas/cotizaciones/[id]'>
): Promise<Metadata> {
  const { id } = await props.params;
  const supabase = await crearClienteServidor();
  const { data } = await supabase
    .from('cotizaciones').select('numero').eq('id', Number(id)).single();
  return { title: data?.numero ?? 'Cotización' };
}

const TONO: Record<string, 'ok' | 'atencion' | 'critico' | 'info' | 'neutro'> = {
  aceptada: 'ok', enviada: 'info', borrador: 'neutro',
  rechazada: 'critico', vencida: 'atencion',
};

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
export default async function FichaCotizacion(props: PageProps<'/ventas/cotizaciones/[id]'>) {
  const { id } = await props.params;
  const q = await props.searchParams;
  const cotId = Number(id);
  /* Si se llegó rebotado desde «editar», se dice por qué (antes volvía en silencio). */
  const noEditable = typeof q.nohayeditar === 'string' ? q.nohayeditar : null;

  const supabase = await crearClienteServidor();
  const usuario = await obtenerUsuarioActual();
  const puedeOperar = puedeVender((usuario?.rol ?? 'consulta') as Rol);

  /*
   * El pedido se consulta aquí, junto a la cotización, porque la botonera de
   * la cabecera necesita saber si ya se convirtió: es lo que decide si los
   * botones de editar y eliminar salen activos o apagados. Son dos consultas
   * ligeras, ambas por clave.
   */
  const [{ data: cot }, { data: pedido }, requiereAprobacion] = await Promise.all([
    supabase
      .from('cotizaciones')
      .select('*, clientes(id, razon_social, pais, moneda, bloqueado, direccion, ruc_tax_id, etiqueta_tax_id, vendedores(nombre)), vendedores(nombre), destinos(puerto, pais), listas_precio(nombre), usuarios!cotizaciones_creado_por_fkey(nombre), aprobador:usuarios!cotizaciones_aprobada_por_fkey(nombre), autorizador:usuarios!cotizaciones_modificacion_autorizada_por_fkey(nombre)')
      .eq('id', cotId)
      .single(),
    supabase
      .from('pedidos')
      .select('id, numero_proforma, ciclo')
      .eq('cotizacion_id', cotId)
      .maybeSingle(),
    aprobacionObligatoria(),
  ]);

  if (!cot) notFound();

  const estado = cot.estado as string;
  const aprobada = Boolean(cot.aprobada_en);
  // Facultad de la PERSONA, no del cargo: la marca el maestro de usuarios.
  const puedeAprobar = usuario?.aprueba_cotizaciones === true;
  /* 076: una oferta con la validez vencida no se aprueba: hay que actualizarla antes. */
  const vencidaLaValidez = validezVencida(cot.vence_el as string | null, hoyEnLima());
  /* El aviso se dice según quién lo lee: quien edita la actualiza; quien
     aprueba se la pide a Comercial (ver mensajeValidezVencida). */
  const avisoVencida = vencidaLaValidez
    ? mensajeValidezVencida(String(cot.vence_el), { edita: puedeOperar, aprueba: puedeAprobar })
    : null;

  /*
   * 085 · Modificar una cotización ya aceptada («Observaciones ERP 4», 13).
   * Autoriza quien aprueba cotizaciones o Gerencia; edita quien cotiza. Lo
   * que lo impide (comprobante, despachado, cancelado) lo dice la base, con
   * el mismo texto que daría al intentarlo.
   */
  const puedeAutorizarModificacion = puedeAprobar || usuario?.rol === 'gerencia';
  const modificacion = cot.modificacion_autorizada_en
    ? {
        en: String(cot.modificacion_autorizada_en),
        motivo: String(cot.modificacion_motivo ?? ''),
        quien: campo(cot.autorizador, 'nombre', 'quien aprueba cotizaciones'),
      }
    : null;
  const { data: bloqueoModificar } = pedido && estado === 'aceptada' && puedeOperar
    ? await supabase.rpc('problema_modificar_pedido', { p_pedido_id: pedido.id })
    : { data: null };

  return (
    <>
      <CabeceraPagina
        titulo={cot.numero as string}
        descripcion={`${campo(cot.clientes, 'razon_social')} · ${campo(cot.destinos, 'puerto')}`}
        volver={{ href: '/ventas/cotizaciones', texto: 'Volver a cotizaciones' }}
      >
        <Etiqueta texto={etiquetaEstado(estado)} tono={TONO[estado] ?? 'neutro'} />
        {puedeDescargarDocumentos(usuario?.rol)
          ? (
            <>
              <BotonesDocumento tipo="cotizacion" id={cotId} numero={cot.numero as string} />
              {/* M7 del portal: la cotización en PDF, por correo desde comex@. */}
              <EnviarPorCorreo tipo="cotizacion" id={cotId} numero={cot.numero as string} />
            </>
          )
          : <DocumentosApagados rol={usuario?.rol} />}
        {puedeOperar && (
          <AccionesFicha
            cotizacionId={cotId}
            numero={cot.numero as string}
            estado={estado}
            yaConvertida={!!pedido}
            aprobada={aprobada}
            requiereAprobacion={requiereAprobacion}
            puedeAprobar={puedeAprobar}
            puedeRechazar={ROLES_RECHAZAN_COTIZACION.includes((usuario?.rol ?? 'consulta') as Rol)}
            bloqueoAprobar={avisoVencida}
            bloqueoEliminar={motivoNoEliminarCotizacion(usuario?.rol, estado, cot.numero as string, !!pedido)}
            modificacion={modificacion}
            puedeAutorizarModificacion={puedeAutorizarModificacion}
            puedeEditar={puedeCotizar((usuario?.rol ?? 'consulta') as Rol)}
            bloqueoModificar={(bloqueoModificar as string | null) ?? null}
            pedidoNumero={pedido?.numero_proforma ?? null}
          />
        )}
      </CabeceraPagina>

      {/*
        El estado de la firma se dice ANTES de que el usuario baje a mirar el
        documento: si está esperando aprobación, eso es lo único que importa
        de esta pantalla ahora mismo.
      */}
      {noEditable && (
        <div className="ficha-aviso ficha-aviso-atencion" role="alert" data-aviso="no-editable">
          <Icono nombre="alerta" tamano={17} />
          <span>
            <strong>Esta cotización no se puede editar.</strong>{' '}
            {noEditable === 'convertida'
              ? 'Ya generó un pedido: los precios de una venta cerrada no se cambian.'
              : `Está ${etiquetaEstado(noEditable).toLowerCase()}: solo se corrige una cotización en borrador, aprobada o enviada. Si necesita otra oferta, cree una nueva.`}
          </span>
        </div>
      )}

      {estado === 'borrador' && requiereAprobacion && !aprobada && (
        <div className="ficha-aviso ficha-aviso-atencion" role="status" data-aviso="esperando-aprobacion">
          <Icono nombre="alerta" tamano={17} />
          <span>
            <strong>Esperando aprobación.</strong> Esta oferta no puede salir al cliente hasta que
            una persona autorizada a aprobar cotizaciones revise el precio.{' '}
            {vencidaLaValidez
              ? <strong data-aviso="validez-vencida">{avisoVencida}</strong>
              : puedeAprobar
                ? 'Usted tiene esa facultad: use el botón «Aprobar» de arriba.'
                : 'Avise a quien aprueba cotizaciones para que la revise.'}
          </span>
        </div>
      )}

      {modificacion && estado === 'aceptada' && (
        <div className="ficha-aviso ficha-aviso-atencion" role="status" data-aviso="modificacion-autorizada">
          <Icono nombre="alerta" tamano={17} />
          <span>
            <strong>Modificación autorizada</strong> por {modificacion.quien} el {fechaHora(modificacion.en)}:
            «{modificacion.motivo}». Use «Editar (autorizado)»: al guardar, los cambios pasan también al
            pedido {pedido?.numero_proforma ?? ''} y la autorización se consume.
          </span>
        </div>
      )}

      {aprobada && ['aprobada', 'enviada'].includes(estado) && (
        <div className="ficha-aviso ficha-aviso-ok" role="status">
          <Icono nombre="guardar" tamano={17} />
          <span>
            Aprobada por <strong>{campo(cot.aprobador, 'nombre', 'Gerencia')}</strong> el{' '}
            {fechaHora(cot.aprobada_en as string)}.
            {estado === 'aprobada' && ' Ya se puede enviar al cliente.'}
          </span>
        </div>
      )}

      <Suspense fallback={<CargandoCuerpo />}>
        <CuerpoCotizacion cotId={cotId} cot={cot} pedido={pedido} />
      </Suspense>
    </>
  );
}

function CargandoCuerpo() {
  return (
    <>
      <EsqueletoFicha lineas={3} />
      <EsqueletoTabla filas={5} columnas={8} conFiltros={false} />
      <div className="rejilla-2">
        <EsqueletoFicha lineas={7} />
        <EsqueletoFicha lineas={5} />
      </div>
      <span className="sr-solo" role="status">Cargando la cotización…</span>
    </>
  );
}

/** El detalle: líneas, totales, avisos e historial. */
async function CuerpoCotizacion({
  cotId,
  cot,
  pedido,
}: {
  cotId: number;
  cot: Record<string, unknown>;
  pedido: { id: number; numero_proforma: string; ciclo: string } | null;
}) {
  const supabase = await crearClienteServidor();
  const usuario = await obtenerUsuarioActual();
  const puedeVerImportes = veCostos((usuario?.rol ?? 'consulta') as Rol);

  const cuentasDoc = await cuentasDelDocumento(supabase, 'cotizacion_cuentas', 'cotizacion_id', cotId);

  //  El IGV y los plazos de cada prioridad (observaciones de octubre, puntos 5 y 6).
  const [{ data: parametros }, { data: contratos }] = await Promise.all([
    supabase.from('parametros').select('clave, valor')
      .or('clave.eq.igv_porcentaje,clave.like.plazo_dias_%'),
    supabase.from('contratos').select('id, numero, generado_en').eq('cotizacion_id', cotId)
      .order('generado_en', { ascending: false }),
  ]);
  const igvPct = Number((parametros ?? []).find((p) => p.clave === 'igv_porcentaje')?.valor ?? 18);
  const plazos = diasDePlazos((parametros ?? []) as { clave: string; valor: unknown }[]);

  const { data: lineas } = await supabase
    .from('cotizacion_lineas')
    //  «*»: con la 096 trae también los sacos alternativos de cada línea.
    .select('*, sku_presentaciones(id, skus(codigo, corte, especies(nombre), formatos(nombre)), presentaciones(descripcion, congelamiento))')
    .eq('cotizacion_id', cotId)
    .order('orden');

  const cliente = uno<Record<string, unknown>>(cot.clientes);
  const moneda = cot.moneda as 'USD' | 'PEN';
  const estado = cot.estado as string;

  /* ---- Totales ---- */
  const filas = lineas ?? [];
  const subtotal = filas.reduce(
    (s, l) => s + Number(l.cantidad_tm) * Number(l.precio_tm) * (1 - Number(l.descuento_pct) / 100),
    0
  );
  const toneladas = filas.reduce((s, l) => s + Number(l.cantidad_tm ?? 0), 0);
  const bruto = filas.reduce((s, l) => s + Number(l.cantidad_tm) * Number(l.precio_lista_tm), 0);
  const descuentoTotal = bruto - subtotal;
  //  Lo que paga el cliente: con IGV solo si es nacional, como el PDF.
  const totalDocumento = totalConImpuesto(subtotal, cliente?.pais as string, igvPct);
  const aprobadaAlgunaVez = Boolean(cot.aprobada_en);

  /* ---- Vigencia ---- */
  const diasValidez = Number(cot.validez_dias ?? 15);
  /*
   * El vencimiento es el que guarda la base (`vence_el`, fecha + validez), el
   * mismo que usan el aviso de Aprobar, la lista y el PDF. Antes se sumaban
   * milisegundos a la medianoche UTC de la fecha y, mostrado en hora de Lima,
   * salía un día antes (COT-2026-0130: «vence 25/05» con la base en 26/05).
   */
  const vence = String(cot.vence_el ?? desplazarDias(String(cot.fecha).slice(0, 10), diasValidez)).slice(0, 10);
  const diasRestantes = diasDesdeHoy(vence);
  const vencida = diasRestantes < 0 && !['aceptada', 'rechazada'].includes(estado);

  return (
    <>
      {/* ---- Avisos de situación ---- */}
      {pedido && (
        <div className="ficha-aviso ficha-aviso-ok">
          <Icono nombre="pedido" tamano={17} />
          <span>
            <strong>Esta oferta se cerró.</strong> Generó el pedido{' '}
            <Link href={`/ventas/pedidos/${pedido.id}`}>{pedido.numero_proforma as string}</Link>, que
            está en estado <em>{etiquetaEstado(pedido.ciclo as string)}</em>. Por eso ya no se edita ni
            se elimina sola: para cambiarla, quien aprueba cotizaciones o Gerencia usa «Autorizar
            modificación» (el cambio pasa al pedido); para quitarla, Gerencia elimina el pedido desde su
            ficha y puede eliminar con él esta cotización.
          </span>
        </div>
      )}

      {!pedido && vencida && (
        <div className="ficha-aviso ficha-aviso-atencion">
          <Icono nombre="reloj" tamano={17} />
          <span>
            <strong>La validez expiró</strong> hace {Math.abs(diasRestantes)} días
            ({fecha(vence)}). Si el cliente todavía está interesado, conviene rehacer la oferta con
            los precios vigentes.
          </span>
        </div>
      )}

      {cliente?.bloqueado === true && (
        <div className="ficha-aviso ficha-aviso-critico">
          <Icono nombre="alerta" tamano={17} />
          <span>
            <strong>El cliente tiene el crédito bloqueado.</strong> Esta cotización no se podrá
            convertir en pedido hasta regularizar su situación.
          </span>
        </div>
      )}

      {/* ---- Resumen ---- */}
      <dl className="ficha-resumen">
        <div><dt>Fecha</dt><dd>{fecha(cot.fecha as string)}</dd></div>
        <div><dt>Validez</dt><dd>{diasValidez} días · vence {fecha(vence)}</dd></div>
        <div><dt>Incoterm</dt><dd>{cot.incoterm as string}</dd></div>
        <div><dt>Moneda</dt><dd>{moneda} · TC {num(Number(cot.tipo_cambio), 2)}</dd></div>
        <div><dt>Líneas</dt><dd>{num(filas.length)}</dd></div>
        <div><dt>Toneladas</dt><dd>{num(toneladas, 3)} TM</dd></div>
        {puedeVerImportes && (
          <div><dt>Valor de la oferta</dt><dd>{dinero(subtotal, moneda, 2)}</dd></div>
        )}
      </dl>

      {/* ---- Navegación a entidades relacionadas ---- */}
      <Panel titulo="Ir a" className="mb-espacio">
        <div className="ficha-enlaces">
          {cliente?.id ? (
            <Link href={`/ventas/clientes/${cliente.id}`} className="ficha-enlace">
              <Icono nombre="clientes" tamano={15} />
              <span>
                <strong>{String(cliente.razon_social)}</strong>
                <br /><small>Ficha del cliente</small>
              </span>
            </Link>
          ) : null}

          {pedido && (
            <Link href={`/ventas/pedidos/${pedido.id}`} className="ficha-enlace">
              <Icono nombre="pedido" tamano={15} />
              <span>
                <strong>{pedido.numero_proforma as string}</strong>
                <br /><small>Pedido generado</small>
              </span>
            </Link>
          )}

          {/*
            EL CONTRATO (observaciones de octubre, punto 8). Solo cuando la
            oferta ya está aprobada: un contrato sobre un precio que nadie
            autorizó no sirve.
          */}
          {aprobadaAlgunaVez && puedeDescargarDocumentos(usuario?.rol) && (
            <Link href={`/ventas/cotizaciones/${cotId}/contrato`} className="ficha-enlace" data-enlace="contrato">
              <Icono nombre="cotizacion" tamano={15} />
              <span>
                <strong>Contrato</strong>
                <br />
                <small>
                  {(contratos ?? []).length
                    ? `${contratos![0].numero} · ${(contratos ?? []).length} generado${(contratos ?? []).length === 1 ? '' : 's'}`
                    : 'Generar desde la plantilla'}
                </small>
              </span>
            </Link>
          )}

          <Link href="/ventas/disponibilidad" className="ficha-enlace">
            <Icono nombre="disponibilidad" tamano={15} />
            <span>
              <strong>Disponibilidad</strong>
              <br /><small>Ver stock de estos productos</small>
            </span>
          </Link>
        </div>
      </Panel>


      {/* ---- Entrega y pago (observaciones de octubre, puntos 3 a 6) ---- */}
      <BloqueCondiciones
        tipo="cotizacion"
        id={cotId}
        moneda={moneda}
        total={totalDocumento}
        doc={cot}
        desde={String(cot.fecha ?? '').slice(0, 10) || hoyEnLima()}
        plazos={plazos}
        hoy={hoyEnLima()}
        puedeRegistrarAbono={!pedido && puedeVender((usuario?.rol ?? 'consulta') as Rol)}
        puedeVerImportes={puedeVerImportes}
      />

      {/* ---- Contacto y cuentas: lo que sale impreso en el documento ---- */}
      <div className="rejilla-2 mb-espacio">
        {/*
          085 · Los datos del cliente con los que se imprime (punto 01 de
          «Observaciones ERP 4»): fijados al emitirla y heredados por la
          proforma. Si la ficha cambió, se avisa y se puede actualizar.
        */}
        <PanelDatosCliente
          tipo="cotizacion"
          id={cotId}
          doc={cot}
          ficha={cliente}
          vendedor={campo(cot.vendedores, 'nombre', '') || null}
          vendedorFicha={campo(cliente?.vendedores, 'nombre', '') || null}
          puede={puedeVender((usuario?.rol ?? 'consulta') as Rol)}
          bloqueo={pedido ? `Ya generó el pedido ${pedido.numero_proforma}: actualice los datos en el pedido (la cotización queda como se ofreció).` : null}
        />

        <Panel titulo="Dirigido a">
          {!cot.contacto_nombre ? (
            <Vacio
              titulo="Sin contacto"
              mensaje="Este documento no indica a qué persona del cliente va dirigido. No es obligatorio, pero quien lo reciba no sabrá para quién es."
            />
          ) : (
            <dl className="ficha">
              <div><dt>Nombre</dt><dd>{cot.contacto_nombre as string}</dd></div>
              <div><dt>Cargo</dt><dd>{(cot.contacto_cargo as string) ?? '—'}</dd></div>
              <div><dt>Teléfono</dt><dd className="mono">{(cot.contacto_telefono as string) ?? '—'}</dd></div>
              <div><dt>Correo</dt><dd className="mono">{(cot.contacto_email as string) ?? '—'}</dd></div>
            </dl>
          )}
        </Panel>

        <Panel titulo={`Cuentas de cobro · ${cuentasDoc.length}`}>
          {cuentasDoc.length === 0 ? (
            <Vacio
              titulo="Sin cuentas"
              mensaje="El documento saldrá sin datos de pago: el cliente tendrá que llamar para preguntar dónde deposita."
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

      {/* ---- Líneas ---- */}
      <Panel titulo={`Productos ofertados · ${filas.length}`} className="mb-espacio">
        {filas.length === 0 ? (
          <Vacio titulo="Sin productos" mensaje="Esta cotización no tiene líneas registradas." />
        ) : (
          <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
            <table className="datos">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Producto</th>
                  <th>Presentación</th>
                  <th className="num">Cantidad</th>
                  {puedeVerImportes && (
                    <>
                      <th className="num">Precio lista</th>
                      <th className="num">Desc.</th>
                      <th className="num">Precio final</th>
                      <th className="num">Importe</th>
                      <th className="num">Costo est. US$/TM</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {filas.map((l) => {
                  const sp = uno<Record<string, unknown>>(l.sku_presentaciones);
                  const sku = uno<Record<string, unknown>>(sp?.skus);
                  const importe =
                    Number(l.cantidad_tm) * Number(l.precio_tm) * (1 - Number(l.descuento_pct) / 100);
                  return (
                    <tr key={l.id as number}>
                      <td className="mono">{campo(sku, 'codigo')}</td>
                      <td>
                        {campo(sku?.especies, 'nombre')} · {campo(sku?.formatos, 'nombre')}
                        <br />
                        <span style={{ color: 'var(--tinta-3)', fontSize: '.74rem' }}>
                          {campo(sku, 'corte')}
                        </span>
                      </td>
                      <td className="mono">
                        {campo(sp?.presentaciones, 'descripcion')}
                        <span style={{ display: 'block', color: 'var(--tinta-3)', fontSize: '.72rem', fontFamily: 'inherit' }}>
                          {etiquetaClave(campo(sp?.presentaciones, 'congelamiento'))}
                        </span>
                        {/* 096 · Isaac (30/11): los otros sacos que acepta el cliente. */}
                        {leerSacosAlternativos(l.sacos_alternativos_kg).length > 0 && (
                          <span style={{ display: 'block', color: 'var(--acento)', fontSize: '.72rem', fontFamily: 'inherit' }}
                                data-celda="sacos-alternativos">
                            También acepta sacos de {leerSacosAlternativos(l.sacos_alternativos_kg).map((k) => `${num(k, k % 1 ? 1 : 0)} kg`).join(' / ')}
                          </span>
                        )}
                      </td>
                      <td className="num">{num(l.cantidad_tm, 3)} TM</td>
                      {puedeVerImportes && (
                        <>
                          <td className="num">{num(l.precio_lista_tm, 2)}</td>
                          <td className="num">
                            {Number(l.descuento_pct) > 0 ? (
                              <span style={{ color: 'var(--atencion)' }}>{pct(l.descuento_pct)}</span>
                            ) : '—'}
                          </td>
                          <td className="num">{num(l.precio_tm, 2)}</td>
                          <td className="num"><strong>{dinero(importe, moneda, 2)}</strong></td>
                          {/* El costo vigente al cotizar (067): pasa al pedido al convertir. */}
                          <td className="num" data-costo-estimado={l.costo_estimado_tm == null ? 'sin-costo' : Number(l.costo_estimado_tm)}>
                            {l.costo_estimado_tm == null
                              ? <Etiqueta texto="Sin costo estimado" tono="atencion" />
                              : num(Number(l.costo_estimado_tm), 2)}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              {puedeVerImportes && (
                <tfoot>
                  <tr style={{ background: 'var(--superficie-2)', fontWeight: 600 }}>
                    <td colSpan={3}>Total</td>
                    <td className="num">{num(toneladas, 3)} TM</td>
                    <td className="num"></td>
                    <td className="num">
                      {descuentoTotal > 0 ? (
                        <span style={{ color: 'var(--atencion)' }}>
                          −{dinero(descuentoTotal, moneda, 0)}
                        </span>
                      ) : '—'}
                    </td>
                    <td className="num"></td>
                    <td className="num">
                      <strong style={{ color: 'var(--acento)' }}>{dinero(subtotal, moneda, 2)}</strong>
                    </td>
                    <td className="num"></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </Panel>

      {/* ---- Datos administrativos ---- */}
      <div className="rejilla-2 mb-espacio">
        <Panel titulo="Datos de la oferta">
          <dl className="ficha">
            <div><dt>Cliente</dt><dd>{campo(cot.clientes, 'razon_social')}</dd></div>
            <div><dt>País</dt><dd>{campo(cot.clientes, 'pais')}</dd></div>
            <div><dt>Vendedor</dt><dd>{campo(cot.vendedores, 'nombre', 'Sin vendedor')}</dd></div>
            <div><dt>Destino</dt><dd>{campo(cot.destinos, 'puerto')}</dd></div>
            <div><dt>Lista de precio</dt><dd>{campo(cot.listas_precio, 'nombre')}</dd></div>
            <div><dt>Creada por</dt><dd>{campo(cot.usuarios, 'nombre')}</dd></div>
            {cot.observaciones ? (
              <div><dt>Observaciones</dt><dd>{cot.observaciones as string}</dd></div>
            ) : null}
          </dl>
        </Panel>

        <Panel titulo="Historial de esta cotización">
          <Historial entidad="cotizaciones" entidadId={cotId} />
        </Panel>
      </div>

      {/* M7 del portal: cada envío por correo desde comex@ (fecha, destinatarios, usuario). */}
      <EnviosDocumento entidad="cotizaciones" entidadId={cotId} tipos={['cotizacion']} />
    </>
  );
}
