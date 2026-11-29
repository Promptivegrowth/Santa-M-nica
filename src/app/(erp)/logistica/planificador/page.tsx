/**
 * ============================================================================
 *  PLANIFICADOR DE EMBARQUES · el calendario de salidas
 * ============================================================================
 *  Muestra qué sale cada día, desde qué bodega, hacia qué destino, con cuánta
 *  carga y para qué cliente.
 *
 *  Dos reglas del negocio quedan visibles aquí:
 *   · Se opera de lunes a sábado. El domingo se puede despachar, pero tiene un
 *     sobrecosto (ambas cosas son parámetros configurables).
 *   · Hay un tope de almacenes despachando en simultáneo. Oliver indicó que
 *     cuatro ya es el límite práctico; el calendario pinta en rojo el día que
 *     lo supera, que es la información que hace falta para mover un embarque
 *     antes de que llegue la fecha.
 *
 *  POR QUÉ EL MES ENTERO Y NO UNA VENTANA MÓVIL
 *  La versión anterior traía «desde hace una semana hasta dentro de un mes».
 *  Eso hace imposible comparar dos meses o enseñar el mes cerrado a alguien:
 *  la ventana se mueve sola. Con el mes como unidad, la dirección web es
 *  estable y se puede compartir: /logistica/planificador?mes=2026-09.
 * ============================================================================
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { hoyEnLima } from '@/lib/fechas';
import { CabeceraPagina, RejillaKpi, Kpi, Panel } from '@/components/ui/Pagina';
import { CalendarioEmbarques, type EmbarqueCalendario } from './Calendario';
import { num, tm } from '@/lib/formato';
import { uno, campo } from '@/lib/relaciones';
import { lugarDe } from '@/lib/bodegasSalida';
import { rolPuedeVerRuta, type Rol } from '@/lib/navegacion';
import { semanaIso } from '@/lib/numeroPacking';
import { cargarProgramacion, rangoDeParametros } from '@/lib/programacionDatos';
import { TablaProgramacion } from '../TablaProgramacion';
import '../programacion.css';

export const metadata: Metadata = { title: 'Planificador' };
export const dynamic = 'force-dynamic';

/*
 * Quién puede fijar el tope de peso de una salida.
 *
 * Comercial en primer lugar, porque el dato es suyo: lo conoce por el destino
 * del cliente y hoy lo comunica por correo. Comex y las jefaturas también,
 * porque son quienes reciben el aviso de la naviera cuando llega tarde.
 * Almacén no: lo consume, no lo decide.
 */
const PUEDEN_FIJAR_TOPES = ['gerencia', 'operaciones', 'comercial', 'comex'];

/**
 * Interpreta el parámetro `mes` ('AAAA-MM'). Si no viene o viene mal, se
 * planta en el mes de hoy en lugar de fallar: un parámetro escrito a mano en
 * la barra de direcciones no puede tumbar una pantalla.
 */
function mesPedido(valor: string | undefined, hoy: string): { anio: number; mes: number } {
  const m = /^(\d{4})-(\d{2})$/.exec(valor ?? '');
  if (m) {
    const anio = Number(m[1]);
    const mes = Number(m[2]) - 1;
    if (anio >= 2000 && anio <= 2100 && mes >= 0 && mes <= 11) return { anio, mes };
  }
  return { anio: Number(hoy.slice(0, 4)), mes: Number(hoy.slice(5, 7)) - 1 };
}

export default async function PaginaPlanificador(props: PageProps<'/logistica/planificador'>) {
  const q = await props.searchParams;
  const supabase = await crearClienteServidor();
  const usuario = await obtenerUsuarioActual();

  const hoy = hoyEnLima();
  /*
   * «Ver en el calendario» desde la ficha de un embarque llega con
   * ?embarque=ID: se abre el mes de ese embarque y su día queda elegido.
   * Antes el parámetro se ignoraba y siempre se abría el mes actual.
   */
  const idEmbarque = Number(q.embarque);
  const { data: embPedido } = Number.isInteger(idEmbarque) && idEmbarque > 0
    ? await supabase.from('embarques').select('fecha_programada').eq('id', idEmbarque).maybeSingle()
    : { data: null };
  const diaEmbarque = (embPedido?.fecha_programada as string | undefined)?.slice(0, 10);
  const { anio, mes } = mesPedido((q.mes as string | undefined) ?? diaEmbarque?.slice(0, 7), hoy);

  /*
   * LA LISTA DEL MES («Observaciones ERP 4», puntos 10 y 11). Oliver: «la
   * vista que más vamos a usar es la lista», con filtro en cada columna
   * (almacén, operador logístico, naviera…). Es la misma tabla que la
   * pantalla Embarques, acotada al mes que se mira aquí, y se descarga en
   * Excel o PDF con esos mismos filtros.
   */
  const mesTexto = `${anio}-${String(mes + 1).padStart(2, '0')}`;
  const vistaLista = q.vista === 'lista';
  const pestanas = (
    <nav className="prog-vistas" aria-label="Cómo ver el planificador">
      <Link href={`/logistica/planificador?mes=${mesTexto}`} aria-current={vistaLista ? undefined : 'page'} data-vista="calendario">Calendario</Link>
      <Link href={`/logistica/planificador?vista=lista&mes=${mesTexto}`} aria-current={vistaLista ? 'page' : undefined} data-vista="lista">Lista</Link>
    </nav>
  );
  if (vistaLista) {
    const rango = rangoDeParametros({ vista: 'lista', mes: mesTexto }, hoy);
    const filas = await cargarProgramacion(supabase, { desde: rango.desde, hasta: rango.hasta });
    const vecino = (d: number) => {
      const f = new Date(Date.UTC(anio, mes + d, 1));
      return `${f.getUTCFullYear()}-${String(f.getUTCMonth() + 1).padStart(2, '0')}`;
    };
    const NOMBRES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    return (
      <>
        <CabeceraPagina
          titulo="Planificador de embarques"
          descripcion="La programación del mes en lista, como su Excel. Filtre en cada columna (almacén, operador logístico, naviera, estado…) y descargue lo que ve."
        >
          {pestanas}
          <Link href="/logistica/embarques" className="btn btn-secundario">Ver todas las semanas</Link>
        </CabeceraPagina>
        <div className="atajos-fecha" style={{ padding: '0 0 .8rem', display: 'flex', gap: '.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <Link href={`/logistica/planificador?vista=lista&mes=${vecino(-1)}`} className="btn btn-sutil" scroll={false}>← {NOMBRES[(mes + 11) % 12]}</Link>
          <strong>{NOMBRES[mes]} {anio}</strong>
          <Link href={`/logistica/planificador?vista=lista&mes=${vecino(1)}`} className="btn btn-sutil" scroll={false}>{NOMBRES[(mes + 1) % 12]} →</Link>
        </div>
        <Panel titulo={`Programación de ${NOMBRES[mes].toLowerCase()} de ${anio}`}>
          <TablaProgramacion filas={filas} descripcionRango={rango.descripcion}
                             conFicha={rolPuedeVerRuta((usuario?.rol ?? 'consulta') as Rol, '/logistica/embarques')} />
        </Panel>
      </>
    );
  }

  /*
   * El rango que se pide a la base de datos incluye los días de relleno que
   * el calendario pinta de los meses vecinos: si no, la primera semana
   * aparecería vacía aunque el lunes 31 de agosto hubiera dos salidas.
   */
  const primero = new Date(Date.UTC(anio, mes, 1));
  const desde = new Date(primero.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  // Date.UTC devuelve milisegundos, no una fecha: se le suma directamente.
  const hasta = new Date(Date.UTC(anio, mes + 1, 0) + 7 * 86400000)
    .toISOString().slice(0, 10);

  const [{ data: crudos }, { data: params }] = await Promise.all([
    supabase
      .from('embarques')
      // La cadena del select va entera en un literal, sin concatenar: Supabase
      // deduce los tipos de la consulta leyendo ese texto en tiempo de
      // compilación, y una suma de cadenas le impide hacerlo.
      .select(
        'id, numero, fecha_programada, estado, booking, naviera, observaciones, semana_despacho, fecha_zarpe, operador_logistico, numero_packing, almacenes(nombre, operador), destinos(puerto, pais), packing_lists(codigo, contenedor, estado, packing_lineas(bultos, peso_neto_kg)), embarque_pedidos(pedidos(id, numero_proforma, peso_neto_max_kg, peso_bruto_max_kg, nota_restricciones, clientes(razon_social), pedido_lineas(cantidad_tm, sku_presentaciones(skus(codigo, corte)))))'
      )
      .gte('fecha_programada', desde)
      .lte('fecha_programada', hasta)
      .order('fecha_programada'),
    supabase.from('parametros').select('clave, valor')
      .in('clave', ['despachos_simultaneos_max', 'recargo_domingo_pct']),
  ]);

  const topeSimultaneo = Number(params?.find((p) => p.clave === 'despachos_simultaneos_max')?.valor ?? 4);
  const recargoDomingo = Number(params?.find((p) => p.clave === 'recargo_domingo_pct')?.valor ?? 35);

  /* ---- Se aplana a la forma que consume el calendario ----
     La conversión se hace AQUÍ y no en el componente: el navegador no tiene
     por qué recibir el árbol entero de relaciones anidadas para pintar una
     ficha de dos líneas. */
  const embarques: EmbarqueCalendario[] = (crudos ?? []).map((e) => {
    const packings = (Array.isArray(e.packing_lists) ? e.packing_lists : [e.packing_lists])
      .filter(Boolean) as Record<string, unknown>[];

    let kg = 0;
    let bultos = 0;
    for (const p of packings) {
      for (const l of (p.packing_lineas ?? []) as Record<string, unknown>[]) {
        kg += Number(l.peso_neto_kg ?? 0);
        bultos += Number(l.bultos ?? 0);
      }
    }

    /*
     * DE DÓNDE SALE LA CARGA DE UN DÍA
     *
     * Si el embarque ya tiene packing, el peso es el REAL: lo que se cargó,
     * pallet por pallet. Si todavía no lo tiene —que es lo normal en un
     * embarque planificado a tres semanas vista— ese peso es cero, y pintar
     * «0,0 TM» en el calendario haría creer que el embarque va vacío.
     *
     * En ese caso se usa lo COMPROMETIDO en los pedidos que van dentro. Es
     * una previsión, no una realidad, y la pantalla lo dice: la ficha marca
     * cuál de las dos cifras está enseñando. Mezclarlas sin avisar sería
     * peor que no dar la cifra.
     */
    const pedidos = ((e.embarque_pedidos ?? []) as Record<string, unknown>[])
      .map((ep) => uno<Record<string, unknown>>(ep.pedidos))
      .filter(Boolean) as Record<string, unknown>[];

    const tmComprometidas = pedidos.reduce(
      (suma, ped) => suma + ((ped.pedido_lineas ?? []) as Record<string, unknown>[])
        .reduce((s, l) => s + Number(l.cantidad_tm ?? 0), 0),
      0
    );

    const hayPacking = kg > 0;

    // Un embarque puede consolidar varios pedidos: si son de un solo cliente
    // se nombra; si son de varios, se dice cuántos en vez de mentir con uno.
    const clientes = new Set(
      pedidos
        .map((ped) => campo(ped.clientes, 'razon_social'))
        .filter((c) => c && c !== '—')
    );

    const dst = uno<Record<string, unknown>>(e.destinos);

    /*
     * QUÉ PRODUCTO VA EN ESTA SALIDA.
     *
     * Se pidió en la reunión: «que salga el SKU [...] en esa tarjeta». Sin él
     * el calendario dice que hay un embarque a Tailandia pero no de qué, y esa
     * es justamente la pregunta que se hace quien mira la agenda de la semana.
     *
     * Se acumulan las toneladas por código para poder enseñar primero el que
     * más pesa: si van tres productos, el que identifica la salida es el que
     * llena el contenedor.
     */
    const tmPorSku = new Map<string, number>();
    for (const ped of pedidos) {
      for (const l of (ped.pedido_lineas ?? []) as Record<string, unknown>[]) {
        const sp = uno<Record<string, unknown>>(l.sku_presentaciones);
        const sku = uno<Record<string, unknown>>(sp?.skus);
        const codigo = String(sku?.codigo ?? '').trim();
        if (!codigo) continue;
        tmPorSku.set(codigo, (tmPorSku.get(codigo) ?? 0) + Number(l.cantidad_tm ?? 0));
      }
    }
    const skus = [...tmPorSku.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([codigo]) => codigo);

    /*
     * EL TOPE QUE RIGE.
     * Manda el que Comercial confirmó para esta salida; si no lo hay, el del
     * pedidos que lleva: manda EL MÁS ESTRICTO. Basta que un cliente no
     * admita más de veintiséis toneladas para que el contenedor no pueda
     * llevar más, aunque el otro pedido admita treinta.
     *
     * Ya no hay tope por destino ni por embarque. Oliver fue claro: «esa
     * restricción debe registrarse en el pedido, ya que no hay un maestro; el
     * 90 % de las observaciones son que el cliente indica a Comercial».
     */
    const conTope = pedidos
      .map((x) => ({
        proforma: String(x?.numero_proforma ?? ''),
        neto: x?.peso_neto_max_kg == null ? null : Number(x.peso_neto_max_kg),
        bruto: x?.peso_bruto_max_kg == null ? null : Number(x.peso_bruto_max_kg),
        nota: (x?.nota_restricciones as string) ?? null,
      }))
      .filter((x) => x.neto !== null || x.bruto !== null || x.nota);

    const netos = conTope.map((x) => x.neto).filter((n): n is number => n !== null);
    const brutos = conTope.map((x) => x.bruto).filter((n): n is number => n !== null);
    const topeNeto = netos.length ? Math.min(...netos) : null;
    const topeBruto = brutos.length ? Math.min(...brutos) : null;

    // De qué proforma sale el límite que manda, para poder ir a corregirlo.
    const proformaDelTope =
      topeNeto === null ? null : (conTope.find((x) => x.neto === topeNeto)?.proforma ?? null);

    const notas = conTope
      .filter((x) => x.nota)
      .map((x) => (pedidos.length > 1 ? `${x.proforma}: ${x.nota}` : x.nota))
      .join(' · ') || null;

    return {
      id: e.id as number,
      numero: e.numero as string,
      dia: e.fecha_programada as string,
      estado: e.estado as string,
      //  Santa Mónica es un solo almacén de salida, no tres cámaras (Dany, 28/11).
      almacen: lugarDe({ nombre: campo(e.almacenes, 'nombre'), operador: campo(e.almacenes, 'operador', '') || null }),
      destino: (dst?.puerto as string) ?? 'Sin destino',
      pais: (dst?.pais as string) ?? '',
      cliente:
        clientes.size === 1 ? [...clientes][0] as string
        : clientes.size > 1 ? `${clientes.size} clientes consolidados`
        : null,
      contenedor: (packings[0]?.contenedor as string) ?? null,
      booking: (e.booking as string) ?? null,
      naviera: (e.naviera as string) ?? null,
      semana: e.semana_despacho == null ? semanaIso(String(e.fecha_programada)) : Number(e.semana_despacho),
      zarpe: (e.fecha_zarpe as string) ?? null,
      operador: (e.operador_logistico as string) ?? null,
      pl: [...new Set([e.numero_packing as string | null, ...packings.filter((p) => p.estado !== 'anulado').map((p) => p.codigo as string)].filter(Boolean))].join(', ') || null,
      tm: hayPacking ? kg / 1000 : tmComprometidas,
      bultos: hayPacking ? bultos : 0,
      cargaReal: hayPacking,
      pedidos: pedidos.length,
      skus,
      topeNetoKg: topeNeto,
      topeBrutoKg: topeBruto,
      proformaDelTope,
      // Solo con UN pedido se puede enlazar sin ambigüedad al sitio donde se
      // edita la restricción.
      pedidoId: pedidos.length === 1 ? (Number(pedidos[0]?.id) || null) : null,
      notaComercial: notas,
      // Las observaciones del propio embarque (las de su ficha): coordinaciones,
      // cambios de booking… La guía avisaba que el calendario no las mostraba.
      observaciones: ((e.observaciones as string) ?? '').trim() || null,
      // Solo se compara con la carga REAL: contrastar un tope contra una
      // previsión daría avisos que no significan nada.
      excedeTope: hayPacking && topeNeto !== null ? kg > topeNeto : false,
      cercaDelTope: hayPacking && topeNeto !== null ? kg >= topeNeto * 0.95 : false,
      cargadoKg: kg,
    };
  });

  /* ---- Indicadores del MES, no del rango con relleno ---- */
  const delMes = embarques.filter(
    (e) => Number(e.dia.slice(0, 4)) === anio && Number(e.dia.slice(5, 7)) === mes + 1
  );

  const porDia = new Map<string, EmbarqueCalendario[]>();
  for (const e of delMes) {
    if (!porDia.has(e.dia)) porDia.set(e.dia, []);
    porDia.get(e.dia)!.push(e);
  }

  const diasSobreTope = [...porDia.values()]
    .filter((lista) => new Set(lista.map((e) => e.almacen)).size > topeSimultaneo).length;
  const domingos = [...porDia.keys()]
    .filter((d) => new Date(d + 'T12:00:00Z').getUTCDay() === 0).length;
  const tmMes = delMes.reduce((s, e) => s + e.tm, 0);
  const sinPacking = delMes.filter((e) => !e.cargaReal).length;

  return (
    <>
      <CabeceraPagina
        titulo="Planificador de embarques"
        descripcion={`Agenda de salidas del mes. El tope de bodegas despachando a la vez está en ${topeSimultaneo}; despachar en domingo tiene un recargo de ${recargoDomingo} %. Pulse un día para ver su detalle.`}
      >
        {pestanas}
        <Link href="/logistica/embarques" className="btn btn-secundario">Ver lista completa</Link>
      </CabeceraPagina>

      <RejillaKpi>
        <Kpi
          etiqueta="Embarques del mes"
          valor={num(delMes.length)}
          tono="marca"
          nota={`${num(porDia.size)} días con salida`}
          href="#calendario"
        />
        <Kpi
          etiqueta="Carga programada"
          valor={tm(tmMes * 1000)}
          sufijo="TM"
          nota={
            sinPacking > 0
              ? `${sinPacking} sin packing: esa parte es la comprometida`
              : 'Toda con packing cargado'
          }
          href="#calendario"
        />
        <Kpi
          etiqueta="Días sobre el tope simultáneo"
          valor={num(diasSobreTope)}
          tono={diasSobreTope > 0 ? 'atencion' : 'ok'}
          nota={`Más de ${topeSimultaneo} bodegas a la vez`}
          href="#calendario"
        />
        <Kpi
          etiqueta="Salidas en domingo"
          valor={num(domingos)}
          tono={domingos > 0 ? 'atencion' : 'ok'}
          nota={`Con recargo del ${recargoDomingo} %`}
          href="#calendario"
        />
      </RejillaKpi>

      <Panel id="calendario">
        <CalendarioEmbarques
          embarques={embarques}
          anio={anio}
          mes={mes}
          hoy={hoy}
          diaInicial={diaEmbarque}
          puedeFijarTopes={PUEDEN_FIJAR_TOPES.includes(usuario?.rol ?? '')}
        topeSimultaneo={topeSimultaneo}
          recargoDomingo={recargoDomingo}
        />
      </Panel>

      <p className="pie-explicativo">
        El tope de bodegas simultáneas y el recargo de domingo se cambian en{' '}
        <Link href="/configuracion?t=parametros">Configuración → Parámetros</Link>: el calendario
        recalcula los avisos con el valor nuevo, sin tocar el programa. La carga de cada día sale de
        los packing lists ya cargados; un embarque todavía sin packing muestra lo comprometido en sus
        pedidos, marcado con un asterisco, porque todavía es una previsión.
      </p>
    </>
  );
}
