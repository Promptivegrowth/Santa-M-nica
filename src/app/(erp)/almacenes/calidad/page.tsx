/**
 * ============================================================================
 *  CALIDAD · producto observado y liberado
 * ============================================================================
 *  De la reunión con Oliver Tello:
 *
 *    "Tenemos dos condiciones: observado y liberado. Pero en observado puede
 *     haber múltiples motivos: normativos, microbiológicos, fisicoquímicos u
 *     organolépticos."
 *
 *  Y sobre el sustento documental:
 *
 *    "Actualmente no se carga nada, pero sí deberíamos tener un PDF."
 *
 *  Aquí cada dictamen lleva su motivo tipificado, su responsable y su sustento.
 *  Un lote observado NO se puede reservar ni despachar: la base de datos lo
 *  impide, no la pantalla.
 *
 *  OLIVER, 03/12: el detalle va en dos botones. «Producto» primero —especie,
 *  familia, corte y tonelaje de lo observado—, y al pulsar un producto se
 *  despliega el detalle de su observación. «Detalle» es el cuadro de lotes de
 *  siempre.
 * ============================================================================
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { crearClienteServidor } from '@/lib/supabase/servidor';
import { CabeceraPagina, RejillaKpi, Kpi, Panel, Vacio, Etiqueta } from '@/components/ui/Pagina';
import { AccionesLista } from '@/components/ui/Acciones';
import { FilaDesplegable } from '@/components/ui/FilaDesplegable';
import { GraficoBarras } from '@/components/graficos/Graficos';
import { num, tm, fechaHora, etiquetaEstado } from '@/lib/formato';
import { traerTodo } from '@/lib/traerTodo';
import { uno } from '@/lib/relaciones';

export const metadata: Metadata = { title: 'Calidad' };
export const dynamic = 'force-dynamic';

/** El nombre del motivo tipificado, venga como objeto o como lista. */
function nombreMotivo(m: unknown): string | null {
  const x = Array.isArray(m) ? m[0] : m;
  const n = (x as { nombre?: string } | null)?.nombre;
  return n && n.trim() ? n : null;
}

const TONO: Record<string, 'ok' | 'atencion' | 'critico' | 'neutro'> = {
  liberado: 'ok', observado: 'atencion', inmovilizado: 'critico', espera_resultados: 'neutro',
};

export default async function PaginaCalidad(props: PageProps<'/almacenes/calidad'>) {
  const q = await props.searchParams;
  const estado = (q.estado as string) ?? '';
  const vista = q.vista === 'detalle' ? 'detalle' : 'producto';
  const supabase = await crearClienteServidor();

  /* Todos los vigentes (son ~175): el cuadro por producto tiene que sumarlos
     todos, y la API corta en mil sin avisar. */
  const [filas, { data: todos }, { data: bloqueadoTm }, { data: retenido }] = await Promise.all([
    traerTodo<Record<string, unknown>>((d, h) => {
      let c = supabase
        .from('dictamenes_calidad')
        .select('id, tipo, estado, motivo_texto, sustento_url, emitido_en, liberado_en, vigente, motivos(nombre), lotes(id, codigo_pallet, fecha_produccion, sku_presentaciones(skus(codigo, corte, clasificacion_comercial, especies(nombre)))), usuarios!dictamenes_calidad_emitido_por_fkey(nombre)')
        .eq('vigente', true);
      if (estado) c = c.eq('estado', estado);
      return c.order('emitido_en', { ascending: false }).order('id', { ascending: false }).range(d, h);
    }),
    supabase.from('dictamenes_calidad').select('estado, motivo_texto, motivos(nombre)').eq('vigente', true),
    supabase.from('v_resumen_inventario').select('bloqueado_kg').single(),
    //  Las tarjetas en TONELADAS (Oliver: «la base es toneladas»), por la
    //  condición más fuerte de cada pallet. Contar dictámenes no decía cuánto
    //  producto hay: un pallet puede tener tres.
    supabase.from('v_stock_condicion').select('condicion, fisico_kg'),
  ]);

  const toneladas = (c: string) => (retenido ?? []).filter((r) => r.condicion === c)
    .reduce((s, r) => s + Number(r.fisico_kg), 0);
  const pallets = (c: string) => (retenido ?? []).filter((r) => r.condicion === c).length;

  /*
   * Motivos más frecuentes de observación.
   *
   * Se agrupa por el motivo TIPIFICADO, que es para lo que existe el maestro:
   * antes solo se leía el texto escrito, y un dictamen con solo el motivo de
   * la lista no contaba (y en la tabla salía «—»). Si no hay tipificado, cuenta
   * el texto.
   */
  const porMotivo = new Map<string, number>();
  for (const d of todos ?? []) {
    if (d.estado === 'liberado') continue;
    const clave = nombreMotivo(d.motivos) ?? ((d.motivo_texto as string | null)?.trim() || null);
    if (!clave) continue;
    porMotivo.set(clave, (porMotivo.get(clave) ?? 0) + 1);
  }
  const motivos = [...porMotivo.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([etiqueta, valor]) => ({ etiqueta, valor }));

  /*
   * POR PRODUCTO. Lo observado —sin lo liberado, salvo que se filtre por
   * «liberado»— agrupado por SKU. El tonelaje es el que el pallet TIENE HOY
   * en cámara: uno ya despachado suma cero. Un pallet con tres dictámenes
   * cuenta una vez.
   */
  const deProducto = filas.filter((d) => estado || d.estado !== 'liberado');
  const idsLote = [...new Set(deProducto.map((d) => Number(uno<Record<string, unknown>>(d.lotes)?.id)).filter(Boolean))];
  const { data: stockLotes } = idsLote.length
    ? await supabase.from('v_anticuamiento').select('lote_id, fisico_kg').in('lote_id', idsLote)
    : { data: [] as { lote_id: number; fisico_kg: number }[] };
  const kgLote = new Map<number, number>();
  for (const r of stockLotes ?? []) kgLote.set(Number(r.lote_id), (kgLote.get(Number(r.lote_id)) ?? 0) + Number(r.fisico_kg));

  type Producto = {
    sku: string; especie: string; familia: string; corte: string;
    lotes: Set<number>; kg: number; dictamenes: Record<string, unknown>[];
  };
  const porProducto = new Map<string, Producto>();
  for (const d of deProducto) {
    const lote = uno<Record<string, unknown>>(d.lotes);
    const sku = uno<Record<string, unknown>>(uno<Record<string, unknown>>(lote?.sku_presentaciones)?.skus);
    const clave = String(sku?.codigo ?? '—');
    const p = porProducto.get(clave) ?? {
      sku: clave,
      especie: String(uno<Record<string, unknown>>(sku?.especies)?.nombre ?? '—'),
      familia: String(sku?.clasificacion_comercial ?? '—'),
      corte: String(sku?.corte ?? '—'),
      lotes: new Set<number>(), kg: 0, dictamenes: [],
    };
    const idLote = Number(lote?.id);
    if (idLote && !p.lotes.has(idLote)) { p.lotes.add(idLote); p.kg += kgLote.get(idLote) ?? 0; }
    p.dictamenes.push(d);
    porProducto.set(clave, p);
  }
  const productos = [...porProducto.values()].sort((a, b) => b.kg - a.kg || b.lotes.size - a.lotes.size);
  const kgProductos = productos.reduce((t, p) => t + p.kg, 0);

  const enlaceVista = (v: string) => {
    const p = new URLSearchParams();
    if (estado) p.set('estado', estado);
    if (v === 'detalle') p.set('vista', 'detalle');
    const t = p.toString();
    return `/almacenes/calidad${t ? '?' + t : ''}`;
  };

  /** El motivo: el tipificado arriba y lo escrito debajo, si hay los dos. */
  const celdaMotivo = (d: Record<string, unknown>) => {
    const tip = nombreMotivo(d.motivos);
    let txt = (d.motivo_texto as string | null)?.trim() || null;
    /* Si lo escrito repite el tipificado («Producto parasitado» /
       «Producto parasitado»), se muestra una sola vez. */
    if (tip && txt && txt.toLocaleLowerCase('es').replace(/[.\s]+$/, '') === tip.toLocaleLowerCase('es').trim()) txt = null;
    if (!tip && !txt) return '—';
    return (
      <>
        {tip && <strong style={{ fontWeight: 600 }}>{tip}</strong>}
        {tip && txt && <br />}
        {txt && <span style={{ color: 'var(--tinta-2)' }}>{txt}</span>}
      </>
    );
  };

  return (
    <>
      <CabeceraPagina
        titulo="Calidad"
        descripcion="Dictámenes sanitarios por lote. Un lote observado no se puede reservar ni despachar; uno «Solo mercado nacional» sí, pero solo para pedidos nacionales. El sistema aplica estas reglas por sí solo: ninguna pantalla permite saltárselas."
      />

      <RejillaKpi>
        <Kpi etiqueta="Toneladas bloqueadas" valor={tm(bloqueadoTm?.bloqueado_kg ?? 0)} sufijo="TM" tono="critico" href="/almacenes/alertas#condicion" />
        <Kpi etiqueta="Observado" valor={tm(toneladas('observado'))} sufijo="TM" tono="atencion"
             nota={`${num(pallets('observado'))} pallets`} href="/almacenes/calidad?estado=observado" />
        <Kpi etiqueta="Inmovilizado" valor={tm(toneladas('inmovilizado'))} sufijo="TM" tono="critico"
             nota={`${num(pallets('inmovilizado'))} pallets`} href="/almacenes/calidad?estado=inmovilizado" />
        <Kpi etiqueta="Esperando resultados" valor={tm(toneladas('en_espera'))} sufijo="TM" tono="neutro"
             nota={`${num(pallets('en_espera'))} pallets`} href="/almacenes/calidad?estado=espera_resultados" />
        <Kpi etiqueta="Solo mercado nacional" valor={tm(toneladas('condicionado'))} sufijo="TM" tono="ok"
             nota={`${num(pallets('condicionado'))} pallets · libres para pedidos nacionales`} href="/almacenes/alertas?cond=condicionado#condicion" />
      </RejillaKpi>

      {motivos.length > 0 && (
        <Panel titulo="Motivos de observación más frecuentes" className="mb-espacio">
          <GraficoBarras
            datos={motivos}
            formato="entero" sufijo="lotes"
            horizontal
            altura={190}
          />
        </Panel>
      )}

      <Panel
        titulo={vista === 'producto'
          ? `${num(productos.length)} productos · ${tm(kgProductos)} TM`
          : `${num(filas.length)} dictámenes vigentes`}
        acciones={
          <nav className="pestanas-linea no-imprimir" aria-label="Cómo ver los dictámenes">
            <Link href={enlaceVista('producto')} className="pestana" data-activa={vista === 'producto' ? 'si' : 'no'}>Producto</Link>
            <Link href={enlaceVista('detalle')} className="pestana" data-activa={vista === 'detalle' ? 'si' : 'no'}>Detalle</Link>
          </nav>
        }
      >
        {vista === 'producto' ? (
          productos.length === 0 ? (
            <Vacio titulo="Sin producto observado" mensaje="No hay dictámenes con este filtro." />
          ) : (
            <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
              <table className="datos" data-cuadro="calidad-producto">
                <thead>
                  <tr>
                    <th aria-label="Desplegar"></th>
                    <th>Especie</th><th>Familia</th><th>Corte</th>
                    <th className="num">Pallets</th><th className="num">Tonelaje</th>
                  </tr>
                </thead>
                <tbody>
                  {productos.map((p) => (
                    <FilaDesplegable
                      key={p.sku}
                      columnas={6}
                      etiqueta={`Ver la observación de ${p.especie} ${p.corte}`}
                      datosFila={{ 'data-producto': p.sku }}
                      celdas={
                        <>
                          <td>{p.especie}</td>
                          <td>{p.familia}</td>
                          <td><span className="mono" style={{ color: 'var(--tinta-3)' }}>{p.sku}</span> {p.corte}</td>
                          <td className="num">{num(p.lotes.size)}</td>
                          <td className="num"><strong>{tm(p.kg)}</strong> TM</td>
                        </>
                      }
                      detalle={
                        <table className="detalle-proforma">
                          <thead>
                            <tr><th>Lote</th><th>Estado</th><th>Tipo</th><th>Motivo</th><th className="num">TM hoy</th><th>Emitió</th><th className="num">Fecha</th></tr>
                          </thead>
                          <tbody>
                            {p.dictamenes.map((d) => {
                              const lote = uno<Record<string, unknown>>(d.lotes);
                              return (
                                <tr key={d.id as number}>
                                  <td className="mono">
                                    {lote ? <Link href={`/almacenes/lotes/${lote.id}`} className="enlace-ficha">{String(lote.codigo_pallet)}</Link> : '—'}
                                  </td>
                                  <td><Etiqueta texto={etiquetaEstado(d.estado as string)} tono={TONO[d.estado as string] ?? 'neutro'} /></td>
                                  <td>{etiquetaEstado(d.tipo as string)}</td>
                                  <td>{celdaMotivo(d)}</td>
                                  <td className="num">{tm(kgLote.get(Number(lote?.id)) ?? 0)}</td>
                                  <td>{String(uno<Record<string, unknown>>(d.usuarios)?.nombre ?? '—')}</td>
                                  <td className="num">{fechaHora(d.emitido_en as string)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      }
                    />
                  ))}
                </tbody>
                <tfoot>
                  <tr className="fila-total">
                    <td></td><td colSpan={3}><strong>Total</strong></td>
                    <td className="num"><strong>{num(productos.reduce((t, p) => t + p.lotes.size, 0))}</strong></td>
                    <td className="num"><strong>{tm(kgProductos)}</strong> TM</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )
        ) : filas.length === 0 ? (
          <Vacio titulo="Sin dictámenes" mensaje="No hay dictámenes con este filtro." />
        ) : (
          <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
            <table className="datos">
              <thead>
                <tr><th>Estado</th><th>Lote</th><th>Tipo de evaluación</th><th>Motivo</th><th>Sustento</th><th>Emitió</th><th className="num">Fecha</th><th>Acciones</th></tr>
              </thead>
              <tbody>
                {filas.map((d) => {
                  const lote = uno<Record<string, unknown>>(d.lotes);
                  const usr = uno<Record<string, unknown>>(d.usuarios);
                  return (
                    <tr key={d.id as number}>
                      <td><Etiqueta texto={etiquetaEstado(d.estado as string)} tono={TONO[d.estado as string] ?? 'neutro'} /></td>
                      <td className="mono">
                        {lote ? (
                          <Link href={`/almacenes/lotes/${lote.id}`} className="enlace-ficha">
                            {String(lote.codigo_pallet)}
                          </Link>
                        ) : '—'}
                      </td>
                      <td>{etiquetaEstado(d.tipo as string)}</td>
                      <td style={{ fontSize: '.8rem' }} data-celda="motivo">{celdaMotivo(d)}</td>
                      <td>
                        {d.sustento_url ? (
                          <a href={String(d.sustento_url)} target="_blank" rel="noreferrer" className="enlace-dato"
                             title="Abrir el informe que sustenta el dictamen">
                            <Etiqueta texto="Ver sustento" tono="ok" />
                          </a>
                        ) : <Etiqueta texto="Sin sustento" tono="atencion" />}
                      </td>
                      <td style={{ fontSize: '.78rem', color: 'var(--tinta-3)' }}>{String(usr?.nombre ?? '—')}</td>
                      <td className="num" style={{ fontSize: '.72rem' }}>{fechaHora(d.emitido_en as string)}</td>
                      <td>
                        {/* El dictamen no tiene ficha propia: lo que hace falta
                            revisar es el LOTE al que se le puso la observación. */}
                        <AccionesLista
                          ver={lote ? `/almacenes/lotes/${lote.id}` : null}
                          verTitulo="Ver el lote dictaminado"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <p className="pie-explicativo">
        Los cuatro tipos de evaluación (<strong>calidad</strong>, <strong>microbiología</strong>,{' '}
        <strong>cámara</strong> y <strong>producto terminado</strong>) son independientes, igual que
        en el registro actual. Basta que uno esté abierto para que el lote quede bloqueado.
      </p>
    </>
  );
}
