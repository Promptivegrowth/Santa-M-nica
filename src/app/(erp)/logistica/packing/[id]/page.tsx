import Link from 'next/link';
/**
 * ============================================================================
 *  PLANO DE ESTIBA · el mapa de la carga del contenedor
 * ============================================================================
 *  ¿Qué es un plano de estiba? Un contenedor no se llena de cualquier manera:
 *  se carga por FILAS, una detrás de otra, desde el fondo hacia la puerta.
 *  El plano dice exactamente cuántos sacos de cada lote van en cada fila.
 *
 *  ¿Para qué sirve?
 *   · El estibador sabe qué bajar de la cámara y en qué orden.
 *   · El cliente recibe el documento y puede ubicar cualquier lote dentro del
 *     contenedor sin descargarlo entero.
 *   · Si aparece un problema sanitario, se sabe en qué fila estaba el lote.
 *
 *  Hoy este documento se arma a mano en Excel al momento de cargar. Aquí lo
 *  genera el sistema con criterio FIFO: el lote más antiguo se carga primero,
 *  para que el producto viejo salga antes que el nuevo.
 *
 *  El plano reproduce exactamente el formato del archivo PLANO_POT_761 que
 *  entregó el cliente: 22 filas de 61 sacos, y el saldo por fila debe cerrar
 *  en cero.
 * ============================================================================
 */
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { CabeceraPagina, RejillaKpi, Kpi, Panel, Etiqueta } from '@/components/ui/Pagina';
import { Icono } from '@/components/estructura/Icono';
import { EsqueletoKpi, EsqueletoTabla } from '@/components/ui/Esqueleto';
import { Historial } from '@/components/ui/Historial';
import { tm, num, fecha, etiquetaEstado } from '@/lib/formato';
import { BotonDespachar } from './Despachar';
import { PlanoEditable } from './PlanoEditable';
import { CargarLotes } from './CargarLotes';
import { packingVariosAlmacenes } from '../acciones';
import { lugarDe } from '@/lib/bodegasSalida';
import { cargarSalidas } from '@/lib/bodegasSalidaServidor';
import { EditarDatosPacking } from './EditarDatos';
import { plantillasDeParametros, CLAVES_PLANTILLAS } from '@/lib/planoEstiba';
import { CambiarNumeroPacking } from './CambiarNumeroPacking';
import { PUEDEN_PACKING, rolPuede } from '@/lib/permisosLogistica';

export const dynamic = 'force-dynamic';

export async function generateMetadata(props: PageProps<'/logistica/packing/[id]'>): Promise<Metadata> {
  const { id } = await props.params;
  const supabase = await crearClienteServidor();
  const { data } = await supabase.from('packing_lists').select('codigo').eq('id', Number(id)).single();
  return { title: data?.codigo ?? 'Packing list' };
}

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
export default async function PaginaPlano(props: PageProps<'/logistica/packing/[id]'>) {
  const { id } = await props.params;
  const packingId = Number(id);
  const supabase = await crearClienteServidor();

  const [{ data: pk }, usuarioActual] = await Promise.all([
    supabase
      .from('packing_lists')
      .select('*, embarques(numero, booking, naviera, fecha_programada, almacen_id, almacenes(nombre, operador), destinos(puerto, pais)), usuarios!packing_lists_supervisor_id_fkey(nombre)')
      .eq('id', packingId)
      .single(),
    obtenerUsuarioActual(),
  ]);

  if (!pk) notFound();

  // Solo se ofrece despachar lo que todavía no salió.
  const puedeDespachar =
    ['gerencia', 'operaciones', 'almacen', 'comex'].includes(usuarioActual?.rol ?? '') &&
    pk.estado !== 'cerrado' && pk.estado !== 'anulado';

  const embCab = Array.isArray(pk.embarques) ? pk.embarques[0] : pk.embarques;
  const almCab = embCab ? (Array.isArray(embCab.almacenes) ? embCab.almacenes[0] : embCab.almacenes) : null;
  const dstCab = embCab ? (Array.isArray(embCab.destinos) ? embCab.destinos[0] : embCab.destinos) : null;

  return (
    <>
      <CabeceraPagina
        titulo={pk.codigo as string}
        /*
         * El número del embarque va en la descripción, y no solo el destino.
         * Sin él era imposible saber a qué salida pertenece este contenedor:
         * ya pasó que se creara uno en el embarque equivocado y no hubiera
         * forma de notarlo desde esta pantalla.
         */
        descripcion={`Embarque ${embCab?.numero ?? '—'} · contenedor ${pk.contenedor ?? 's/n'} · ${almCab ? lugarDe({ nombre: String(almCab.nombre ?? ''), operador: (almCab.operador as string) ?? null }) : ''} → ${dstCab?.puerto ?? ''}${dstCab?.pais ? ', ' + dstCab.pais : ''}`}
        volver={{ href: '/logistica/packing', texto: 'Volver a packing lists' }}
      >
        {embCab?.numero ? (
          //  A la ficha del embarque, no a la lista: la lista corta en «desde hoy»
          //  y un embarque ya pasado no aparecía.
          <Link href={`/logistica/embarques/${pk.embarque_id}`} className="btn btn-sutil">
            <Icono nombre="embarques" tamano={15} />
            Ver el embarque
          </Link>
        ) : null}
        <Etiqueta
          texto={etiquetaEstado(String(pk.estado))}
          tono={pk.estado === 'cerrado' ? 'ok' : pk.estado === 'en_carga' ? 'atencion' : pk.estado === 'anulado' ? 'critico' : 'neutro'}
        />
      </CabeceraPagina>

      {/*
        El botón de despachar y su panel van AQUÍ, debajo de la cabecera y a
        lo ancho. Dentro de la botonera del título, el panel salía flotando
        arriba a la derecha, encima del propio título y dejando medio ancho de
        página en blanco: es una tabla de ocho datos con dos avisos, no cabe
        en una fila de botones.
      */}
      <div className="fila-despachar no-imprimir">
        <BotonDespachar packingListId={packingId} puede={puedeDespachar} />
      </div>

      <Suspense fallback={<CargandoCuerpo />}>
        <CuerpoPlano packingId={packingId} pk={pk} puedeDespachar={puedeDespachar} />
      </Suspense>
    </>
  );
}

function CargandoCuerpo() {
  return (
    <>
      <EsqueletoKpi cantidad={4} />
      <EsqueletoTabla filas={8} columnas={10} conFiltros={false} />
      <span className="sr-solo" role="status">Cargando el plano de estiba…</span>
    </>
  );
}

/** La matriz lote x fila, que es lo que cuesta calcular. */
async function CuerpoPlano({ packingId, pk, puedeDespachar }: {
  packingId: number;
  pk: Record<string, unknown>;
  puedeDespachar: boolean;
}) {
  const supabase = await crearClienteServidor();
  const usuarioPk = await obtenerUsuarioActual();

  /* De qué almacén sale cada pallet, si la base ya lo guarda (095); si no,
     todos salen de la bodega del embarque. */
  const almacenDeLote = new Map<number, string>();
  if (await packingVariosAlmacenes()) {
    const { data: dondes } = await supabase
      .from('packing_lineas').select('lote_id, almacenes(nombre)').eq('packing_list_id', packingId);
    for (const d of dondes ?? []) {
      const a = Array.isArray(d.almacenes) ? d.almacenes[0] : d.almacenes;
      almacenDeLote.set(Number(d.lote_id), String(a?.nombre ?? ''));
    }
  } else {
    /* Sin la 095: un embarque de Santa Mónica se carga de sus tres cámaras
       (Dany, 28/11). Se dice en cuál está cada pallet mientras no sale. */
    const embPk = Array.isArray(pk.embarques) ? pk.embarques[0] : pk.embarques;
    const grupo = (await cargarSalidas(supabase)).grupo(Number((embPk as Record<string, unknown> | null)?.almacen_id));
    if (grupo.length > 1) {
      const { data: ids } = await supabase.from('packing_lineas').select('lote_id').eq('packing_list_id', packingId);
      const lotesPk = (ids ?? []).map((x) => Number(x.lote_id));
      const { data: dondes } = lotesPk.length
        ? await supabase.from('existencias').select('lote_id, bultos, almacenes(nombre)').in('lote_id', lotesPk).in('almacen_id', grupo).gt('bultos', 0)
        : { data: [] };
      const mayor = new Map<number, number>();
      for (const d of dondes ?? []) {
        const a = Array.isArray(d.almacenes) ? d.almacenes[0] : d.almacenes;
        if (Number(d.bultos) > (mayor.get(Number(d.lote_id)) ?? 0)) {
          mayor.set(Number(d.lote_id), Number(d.bultos));
          almacenDeLote.set(Number(d.lote_id), String(a?.nombre ?? ''));
        }
      }
    }
  }
  const [{ data: lineas }, { data: celdas }, { data: supervisores }, { data: parametros }] = await Promise.all([
    supabase
      .from('packing_lineas')
      .select('lote_id, bultos, peso_neto_kg, bultos_cargados, kg_cargados, motivo_diferencia, detalle_diferencia, lotes(codigo_pallet, codigo_lote, fecha_produccion, sku_presentaciones(skus(codigo, corte, especies(nombre), formatos(nombre)), presentaciones(descripcion, peso_bulto_kg)))')
      .eq('packing_list_id', packingId),
    supabase
      .from('plano_estiba')
      .select('lote_id, fila, sacos')
      .eq('packing_list_id', packingId)
      .order('fila'),
    // Para elegir el supervisor de la carga al editar los datos del contenedor.
    puedeDespachar
      ? supabase.from('usuarios').select('id, nombre').eq('activo', true).in('rol', ['gerencia', 'operaciones', 'almacen', 'comex']).order('nombre')
      : Promise.resolve({ data: [] as { id: string; nombre: string }[] }),
    //  Plantillas de contenedor (40' y 20'), de Configuración (103).
    supabase.from('parametros').select('clave, valor').in('clave', CLAVES_PLANTILLAS),
  ]);
  const plantillas = plantillasDeParametros(new Map((parametros ?? []).map((p) => [String(p.clave), String(p.valor)])));

  const emb = Array.isArray(pk.embarques) ? pk.embarques[0] : pk.embarques;
  const sup = Array.isArray(pk.usuarios) ? pk.usuarios[0] : pk.usuarios;

  const filasContenedor = Number(pk.filas_contenedor ?? 22);
  const sacosPorFila = Number(pk.sacos_por_fila ?? 61);
  /* Cubicaje (103): el límite real del contenedor es el peso. */
  const topeKg = Number(pk.tope_kg ?? 27000) || 27000;

  /* ---- Construimos la matriz lote × fila ---- */
  const lotes = (lineas ?? []).map((l) => {
    const lote = Array.isArray(l.lotes) ? l.lotes[0] : l.lotes;
    const sp = lote ? (Array.isArray(lote.sku_presentaciones) ? lote.sku_presentaciones[0] : lote.sku_presentaciones) : null;
    const sku = sp ? (Array.isArray(sp.skus) ? sp.skus[0] : sp.skus) : null;
    const esp = sku ? (Array.isArray(sku.especies) ? sku.especies[0] : sku.especies) : null;
    const fmt = sku ? (Array.isArray(sku.formatos) ? sku.formatos[0] : sku.formatos) : null;
    const pres = sp ? (Array.isArray(sp.presentaciones) ? sp.presentaciones[0] : sp.presentaciones) : null;
    return {
      loteId: l.lote_id as number,
      pallet: (lote?.codigo_pallet as string) ?? '—',
      codigoLote: (lote?.codigo_lote as string) ?? '',
      fechaProduccion: lote?.fecha_produccion as string,
      especie: (esp?.nombre as string) ?? '',
      formato: (fmt?.nombre as string) ?? '',
      corte: (sku?.corte as string) ?? '',
      presentacion: (pres?.descripcion as string) ?? '',
      pesoBulto: Number(pres?.peso_bulto_kg ?? 0),
      /* De qué almacén sale (095): un contenedor puede llevar de varios. */
      almacen: almacenDeLote.get(Number(l.lote_id)) ?? '',
      bultos: Number(l.bultos ?? 0),
      peso: Number(l.peso_neto_kg ?? 0),
      /* Lo cargado: igual a lo de arriba salvo que al despachar saliera otra cosa (075). */
      bultosCargados: l.bultos_cargados === null || l.bultos_cargados === undefined ? Number(l.bultos ?? 0) : Number(l.bultos_cargados),
      pesoCargado: l.kg_cargados === null || l.kg_cargados === undefined ? Number(l.peso_neto_kg ?? 0) : Number(l.kg_cargados),
      motivo: (l.motivo_diferencia as string) ?? null,
      detalle: (l.detalle_diferencia as string) ?? null,
    };
  }).sort((a, b) => (a.fechaProduccion ?? '').localeCompare(b.fechaProduccion ?? ''));

  /*
   * PALLETS BLOQUEADOS POR CALIDAD (075). Un pallet que Calidad bloqueó
   * después de subirlo al contenedor no puede salir: se marca aquí, antes de
   * pulsar «Despachar», y el despacho lo rechaza en el servidor y en la base.
   */
  const abierto = pk.estado !== 'cerrado' && pk.estado !== 'anulado';
  const bloqueos = abierto
    ? await Promise.all(lotes.map(async (l) => {
        const { data } = await supabase.rpc('lote_bloqueo_texto', { p_lote_id: l.loteId });
        return [l.loteId, (data as string | null) ?? null] as const;
      }))
    : [];
  const bloqueoDe = new Map(bloqueos);
  const bloqueados = lotes.filter((l) => bloqueoDe.get(l.loteId));
  const conDiferencia = lotes.filter((l) => l.motivo);

  // Índice rápido: cuántos sacos del lote X van en la fila Y
  const mapa = new Map<string, number>();
  for (const c of celdas ?? []) {
    mapa.set(`${c.lote_id}:${c.fila}`, Number(c.sacos ?? 0));
  }

  // ¿Hasta qué fila llegó la carga?
  /*
   * Con el contenedor vacío, cero filas. El `Math.max(1, ...)` de antes hacía
   * que un packing recién creado dijera «1 / 22 filas utilizadas» sin tener
   * un solo saco dentro.
   */
  const filaMax = (celdas ?? []).length === 0
    ? 0
    : Math.max(...(celdas ?? []).map((c) => Number(c.fila ?? 0)));
  const columnas = Array.from({ length: filaMax }, (_, i) => i + 1);

  // Totales por fila y comprobación de que el saldo cierra en cero
  const totalPorFila = columnas.map((f) =>
    (celdas ?? []).filter((c) => Number(c.fila) === f).reduce((s, c) => s + Number(c.sacos ?? 0), 0)
  );
  const saldoPorFila = totalPorFila.map((t) => sacosPorFila - t);
  const totalBultos = lotes.reduce((s, l) => s + l.bultos, 0);
  const totalPeso = lotes.reduce((s, l) => s + l.peso, 0);
  const totalBultosCargados = lotes.reduce((s, l) => s + l.bultosCargados, 0);
  const totalPesoCargado = lotes.reduce((s, l) => s + l.pesoCargado, 0);
  /*
   * «Cierra» significa que lo cargado cuadra con el plano. Un contenedor sin
   * nada dentro no cierra ni deja de cerrar: está vacío, y decir «todas las
   * filas completas» con cero sacos era sencillamente falso.
   */
  const vacio = lotes.length === 0;
  const cierraEnCero = !vacio && saldoPorFila.slice(0, -1).every((s) => s === 0);

  return (
    <>
      {bloqueados.length > 0 && (
        <div className="ficha-aviso ficha-aviso-critico" role="alert" data-aviso="bloqueo-calidad">
          <Icono nombre="alerta" tamano={17} />
          <span>
            <strong>
              {bloqueados.length === 1 ? 'Un pallet de este contenedor está bloqueado' : `${bloqueados.length} pallets de este contenedor están bloqueados`} por
              Calidad y no puede{bloqueados.length === 1 ? '' : 'n'} salir:
            </strong>{' '}
            {bloqueados.map((l) => `${l.pallet} (${bloqueoDe.get(l.loteId)})`).join(' · ')}.{' '}
            Quítelo del contenedor y rehaga el plano, o espere a que Calidad lo libere. Si ya lo bajaron
            del contenedor, al despachar use «Ajustar lo que salió»: 0 bultos y «No entró en el contenedor».
          </span>
        </div>
      )}

      {conDiferencia.length > 0 && (
        <div className="ficha-aviso ficha-aviso-atencion" data-aviso="salio-distinto">
          <Icono nombre="alerta" tamano={17} />
          <span>
            <strong>Salió distinto de lo cargado en {conDiferencia.length} pallet{conDiferencia.length === 1 ? '' : 's'}:</strong>{' '}
            se cargaron {num(totalBultosCargados)} bultos ({tm(totalPesoCargado, 3)} TM) y salieron {num(totalBultos)} ({tm(totalPeso, 3)} TM).
            El detalle y el motivo de cada uno están en «Pallets cargados».
          </span>
        </div>
      )}

      <RejillaKpi>
        <Kpi etiqueta={pk.estado === 'cerrado' ? 'Bultos despachados' : 'Total de bultos'} valor={num(totalBultos)}
             nota={conDiferencia.length ? `De ${num(totalBultosCargados)} cargados · ${lotes.length} lotes` : `${lotes.length} lotes distintos`}
             tono={conDiferencia.length ? 'atencion' : undefined} href="#pallets" />
        <Kpi etiqueta={pk.estado === 'cerrado' ? 'Peso despachado' : 'Peso neto'} valor={tm(totalPeso)} sufijo="TM"
             nota={conDiferencia.length ? `De ${tm(totalPesoCargado, 3)} TM cargadas` : `Tope del contenedor: ${tm(topeKg)} TM`}
             tono={abierto && totalPeso > topeKg * 1.02 ? 'critico' : undefined} href="#plano" />
        <Kpi etiqueta="Filas utilizadas" valor={`${filaMax} / ${filasContenedor}`}
             tono={vacio ? 'neutro' : 'marca'}
             nota={`${sacosPorFila} sacos por fila`}
  href="#plano" />
        <Kpi
          etiqueta="Saldo por fila"
          valor={vacio ? 'Vacío' : cierraEnCero ? 'Cierra' : 'Revisar'}
          tono={vacio ? 'neutro' : cierraEnCero ? 'ok' : 'critico'}
          nota={vacio
            ? 'Sin pallets cargados'
            : cierraEnCero ? 'Todas las filas completas' : 'Hay filas incompletas'}
          href="#plano"
        />
      </RejillaKpi>

      {/* ---- Título del documento, como en el formato original ---- */}
      <Panel titulo="Datos del embarque" className="mb-espacio">
        <dl className="ficha ficha-columnas">
          <div>
            <dt>N.° packing list</dt>
            <dd className="mono">
              <span data-codigo-packing>{pk.codigo as string}</span>
              {/* Se corrige en cualquier estado (084): es la numeración de la casa, no un dato fiscal. */}
              {usuarioPk && rolPuede(usuarioPk.rol, PUEDEN_PACKING) && (
                <CambiarNumeroPacking packingId={packingId} actual={pk.codigo as string} puede
                                      noPuede={null} />
              )}
            </dd>
          </div>
          <div><dt>N.° contenedor</dt><dd className="mono">{(pk.contenedor as string) ?? '—'}</dd></div>
          <div><dt>Precinto</dt><dd className="mono">{(pk.precinto as string) ?? '—'}</dd></div>
          <div><dt>Guía de remisión</dt><dd className="mono">{(pk.guia_remision as string) ?? '—'}</dd></div>
          <div><dt>DAM</dt><dd className="mono">{(pk.dam as string) ?? '—'}</dd></div>
          <div><dt>Booking</dt><dd className="mono">{(emb?.booking as string) ?? '—'}</dd></div>
          <div><dt>Naviera</dt><dd>{(emb?.naviera as string) ?? '—'}</dd></div>
          <div><dt>Supervisor</dt><dd>{(sup?.nombre as string) ?? '—'}</dd></div>
          <div><dt>Turno</dt><dd>{pk.turno === 'dia' ? 'Día' : 'Noche'}</dd></div>
          <div><dt>Fecha de carga</dt><dd>{fecha(pk.fecha_carga as string)}</dd></div>
          <div><dt>Hora inicio</dt><dd className="mono">{(pk.hora_inicio as string) ?? '—'}</dd></div>
          <div><dt>Hora fin</dt><dd className="mono">{(pk.hora_fin as string) ?? '—'}</dd></div>
        </dl>
        {/* Precinto, guía y DAM llegan el día de la carga: se completan aquí mientras el packing esté abierto. */}
        {puedeDespachar && (
          <EditarDatosPacking
            packingId={packingId}
            /*
             * El supervisor actual va siempre en la lista, aunque su rol no
             * esté entre los de logística: si faltara, el formulario lo
             * mostraría «sin asignar» y al guardar se borraría sin aviso.
             */
            supervisores={[
              ...(pk.supervisor_id && !(supervisores ?? []).some((s) => String(s.id) === String(pk.supervisor_id))
                ? [{ id: String(pk.supervisor_id), nombre: String(sup?.nombre ?? 'Supervisor actual') }]
                : []),
              ...(supervisores ?? []).map((s) => ({ id: String(s.id), nombre: String(s.nombre) })),
            ]}
            datos={{
              contenedor: (pk.contenedor as string) ?? null,
              precinto: (pk.precinto as string) ?? null,
              guia_remision: (pk.guia_remision as string) ?? null,
              dam: (pk.dam as string) ?? null,
              supervisor_id: (pk.supervisor_id as string) ?? null,
              turno: pk.turno === 'noche' ? 'noche' : 'dia',
              fecha_carga: (pk.fecha_carga as string)?.slice(0, 10) ?? null,
              hora_inicio: (pk.hora_inicio as string)?.slice(0, 5) ?? null,
              hora_fin: (pk.hora_fin as string)?.slice(0, 5) ?? null,
              filas_contenedor: filasContenedor,
              sacos_por_fila: sacosPorFila,
              tope_kg: topeKg,
              observaciones: (pk.observaciones as string) ?? null,
            }}
            plantillas={plantillas}
          />
        )}
      </Panel>

      {/* ══════ EL PLANO ══════ */}
      <Panel id="pallets" titulo="Pallets cargados" className="mb-espacio">
        {/* Primero qué sale, después dónde va dentro del contenedor. */}
        <CargarLotes
          packingId={packingId}
          cargados={lotes.map((l) => ({
            lote_id: l.loteId,
            pallet: l.pallet,
            producto: `${l.especie} · ${l.corte} · ${l.presentacion}`,
            almacen: l.almacen,
            bultos: l.bultos,
            peso: l.peso,
            bultos_cargados: l.bultosCargados,
            peso_cargado: l.pesoCargado,
            motivo: l.motivo,
            detalle: l.detalle,
            bloqueo: bloqueoDe.get(l.loteId) ?? null,
          }))}
          despachado={pk.estado === 'cerrado'}
          puede={puedeDespachar}
        />
      </Panel>

      <Panel id="plano" titulo={`Plano de estiba · ${filasContenedor} filas de ${sacosPorFila} sacos · tope ${tm(topeKg)} TM`}>
        {/*
          El plano es editable: el sistema lo propone con criterio FIFO, pero
          en el muelle mandan cosas que el programa no sabe —lo que se descarga
          primero va en la puerta, un pallet que no pasó calidad obliga a
          recolocar—. Lo que no se puede es guardar un plano imposible.
        */}
        <PlanoEditable
          packingId={packingId}
          lotes={lotes.map((l) => ({
            lote_id: l.loteId,
            codigo_pallet: l.pallet,
            producto: `${l.especie} · ${l.corte} · ${l.presentacion}`,
            // El plano es de lo CARGADO: así se estibó, saliera después lo que saliera.
            bultos: l.bultosCargados,
            kg_saco: l.bultosCargados > 0 ? l.pesoCargado / l.bultosCargados : l.pesoBulto,
          }))}
          topeKg={topeKg}
          celdasIniciales={(celdas ?? []).map((c) => ({
            lote_id: c.lote_id as number,
            fila: Number(c.fila),
            sacos: Number(c.sacos ?? 0),
          }))}
          filas={filasContenedor}
          cupoFila={sacosPorFila}
          puedeEditar={puedeDespachar}
        />

        <p className="pie-explicativo" style={{ padding: '.9rem 1rem 1rem' }}>
          <strong>Cómo leerlo:</strong> cada columna numerada es una fila del contenedor, de la
          primera (al fondo) a la última (junto a la puerta). Cada casilla dice cuántos sacos de ese
          lote van en esa fila. Un lote puede repartirse entre varias filas.
          <br /><br />
          El orden que propone el sistema lo determina la <strong>fecha de producción</strong>: el
          lote más antiguo se carga primero, así el producto viejo sale antes que el nuevo. Ese
          orden se puede cambiar; lo que el sistema no deja es que un lote quede con sacos de más o
          de menos, ni que una fila pase de su cupo.
        </p>
      </Panel>

      <Panel titulo="Historial de este contenedor" className="mb-espacio" >
        <Historial entidad="packing_lists" entidadId={packingId} />
      </Panel>

      <p className="pie-explicativo no-imprimir">
        Este documento se puede imprimir directamente desde el navegador para acompañar la entrega
        al cliente: los menús y botones no aparecen en la impresión.
      </p>
    </>
  );
}
