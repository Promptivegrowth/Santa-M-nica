/**
 * ============================================================================
 *  EXISTENCIAS · cómo se reparte el stock y cuánto vale
 * ============================================================================
 *  Oliver (Gerencia), «Mejora en ERP Ventas», 03/12:
 *
 *    · Los botones, en este orden: Por especie / Por familia comercial /
 *      Por corte. «Por formato» se retira.
 *    · En cada botón, solo el cuadro general y el valorizado, nada más.
 *    · Se baja pulsando: la especie abre sus familias comerciales y la
 *      familia abre sus cortes. El corte abre sus pallets.
 *    · El valorizado, en dos columnas: VALOR USD/TN y VALOR TOTAL USD.
 *    · «Ver por almacén» queda tal cual.
 *
 *  El detalle pallet por pallet —el que usa Almacén para ir a buscar el
 *  producto— y la cobertura por familia siguen enteros en «Ver por lote»
 *  (/almacenes/existencias/lotes).
 * ============================================================================
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { CabeceraPagina, Panel, Vacio, Barra } from '@/components/ui/Pagina';
import { GraficoBarras } from '@/components/graficos/Graficos';
import { Icono } from '@/components/estructura/Icono';
import { tm, dinero } from '@/lib/formato';
import { veCostos, type Rol } from '@/lib/navegacion';
import { traerTodo } from '@/lib/traerTodo';

export const metadata: Metadata = { title: 'Existencias' };
export const dynamic = 'force-dynamic';

type Eje = 'especie' | 'familia' | 'corte';

const EJES: { clave: Eje; titulo: string; columna: string }[] = [
  { clave: 'especie', titulo: 'Por especie', columna: 'Especie' },
  { clave: 'familia', titulo: 'Por familia comercial', columna: 'Familia comercial' },
  { clave: 'corte', titulo: 'Por corte', columna: 'Corte' },
];

/** La dirección de la pantalla con lo que se le pase; lo vacío no se escribe. */
function enlace(ruta: string, p: Record<string, string>) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v) u.set(k, v);
  const t = u.toString();
  return `${ruta}${t ? '?' + t : ''}`;
}

export default async function PaginaExistencias(props: PageProps<'/almacenes/existencias'>) {
  const q = await props.searchParams;
  const supabase = await crearClienteServidor();
  const usuario = await obtenerUsuarioActual();
  const puedeVerCostos = veCostos((usuario?.rol ?? 'consulta') as Rol);

  const especie = (q.especie as string) ?? '';
  const familia = (q.familia as string) ?? '';
  const eje: Eje = q.eje === 'familia' ? 'familia' : q.eje === 'corte' ? 'corte' : 'especie';

  /*
   * El catálogo con stock ya viene agrupado por la base (especie, familia,
   * corte, bodega…): ~1 050 filas en vez de 1 500 lotes. Se pagina porque la
   * API corta en mil sin avisar.
   */
  const cat = await traerTodo<{ especie: string; familia: string; corte: string; fisico_kg: number; valor: number }>(
    (d, h) => supabase.from('v_stock_catalogo').select('especie, familia, corte, fisico_kg, valor').range(d, h)
  );

  /*
   * Un mismo nombre de corte («"B"», «500-1000») existe en varias familias.
   * Mientras no se haya elegido familia, el corte va con su familia al lado:
   * sumar el «"B"» de la aleta con el del filete no sería ningún producto.
   */
  const acumulado = new Map<string, { etiqueta: string; especie: string; familia: string; corte: string; kg: number; valor: number }>();
  for (const c of cat) {
    if (especie && c.especie !== especie) continue;
    if (familia && c.familia !== familia) continue;
    const esp = String(c.especie ?? '') || 'Sin clasificar';
    const fam = String(c.familia ?? '') || 'Sin familia';
    const cor = String(c.corte ?? '') || 'Sin corte';
    const clave = eje === 'especie' ? esp
      : eje === 'familia' ? `${especie ? '' : esp}|${fam}`
      : `${familia ? '' : fam}|${cor}`;
    const etiqueta = eje === 'especie' ? esp
      : eje === 'familia' ? fam
      : familia ? cor : `${cor} · ${fam}`;
    const a = acumulado.get(clave) ?? { etiqueta, especie: esp, familia: fam, corte: cor, kg: 0, valor: 0 };
    a.kg += Number(c.fisico_kg ?? 0);
    a.valor += Number(c.valor ?? 0);
    acumulado.set(clave, a);
  }
  const grupos = [...acumulado.values()].sort((a, b) => b.kg - a.kg);
  const kgTotal = grupos.reduce((t, g) => t + g.kg, 0);
  const valorTotal = grupos.reduce((t, g) => t + g.valor, 0);

  /* Con treinta barras el gráfico no se lee: los diez mayores y el resto junto. */
  const CUANTOS = 10;
  const resto = grupos.slice(CUANTOS);
  const datosGrafico = [
    ...grupos.slice(0, CUANTOS).map((g) => ({ etiqueta: g.etiqueta, valor: g.kg / 1000 })),
    ...(resto.length ? [{ etiqueta: `Otros ${resto.length}`, valor: resto.reduce((t, g) => t + g.kg, 0) / 1000 }] : []),
  ];

  /** A dónde lleva pulsar un grupo: la especie a sus familias, la familia a sus cortes, el corte a sus pallets. */
  function abrir(g: (typeof grupos)[number]) {
    if (eje === 'especie') return { href: enlace('/almacenes/existencias', { eje: 'familia', especie: g.especie }), texto: 'Ver familias' };
    if (eje === 'familia') return { href: enlace('/almacenes/existencias', { eje: 'corte', especie: g.especie, familia: g.familia }), texto: 'Ver cortes' };
    return { href: enlace('/almacenes/existencias/lotes', { especie: g.especie, familia: g.familia, corte: g.corte }), texto: 'Ver pallets' };
  }

  /* Los botones de arriba conservan lo elegido hasta su nivel. */
  const enlaceEje = (clave: Eje) =>
    clave === 'especie' ? '/almacenes/existencias'
    : clave === 'familia' ? enlace('/almacenes/existencias', { eje: 'familia', especie })
    : enlace('/almacenes/existencias', { eje: 'corte', especie, familia });

  const porTn = (valor: number, kg: number) => (kg > 0 && valor > 0 ? dinero(valor / (kg / 1000), 'USD', 0) : '—');

  return (
    <>
      <CabeceraPagina
        titulo="Existencias"
        descripcion="Cómo se reparte el stock y cuánto vale. Pulse una especie para ver sus familias comerciales, y una familia para ver sus cortes."
      >
        <Link href={enlace('/almacenes/existencias/lotes', { especie, familia })} className="btn btn-secundario" data-accion="por-lote">
          <Icono nombre="kardex" tamano={15} />
          Ver por lote
        </Link>
        {/* Dany (21/11): «¿se puede revisar por almacén?», como su Power BI. */}
        <Link href="/almacenes/existencias/por-almacen" className="btn btn-secundario" data-accion="por-almacen">
          <Icono nombre="existencias" tamano={15} />
          Ver por almacén
        </Link>
      </CabeceraPagina>

      <Panel
        titulo="Cómo se reparte el stock"
        acciones={
          <nav className="pestanas-linea no-imprimir">
            {EJES.map((e) => (
              <Link key={e.clave} href={enlaceEje(e.clave)} className="pestana" data-activa={eje === e.clave ? 'si' : 'no'}>
                {e.titulo}
              </Link>
            ))}
          </nav>
        }
      >
        {/* Dónde se está: se vuelve atrás pulsando cualquier tramo. */}
        <div className="atajos-fecha" data-bloque="ruta">
          <Link href="/almacenes/existencias">Todas las especies</Link>
          {especie && <><span>›</span><Link href={enlace('/almacenes/existencias', { eje: 'familia', especie })}>{especie}</Link></>}
          {familia && <><span>›</span><Link href={enlace('/almacenes/existencias', { eje: 'corte', especie, familia })}>{familia}</Link></>}
          <span style={{ marginLeft: 'auto' }}>
            <strong>{tm(kgTotal)} TM</strong>{puedeVerCostos && valorTotal > 0 ? ` · ${dinero(valorTotal, 'USD', 0)}` : ''}
          </span>
        </div>

        {grupos.length === 0 ? (
          <Vacio titulo="Sin stock" mensaje="No hay existencias en esta selección." />
        ) : (
          <>
            <GraficoBarras datos={datosGrafico} formato="decimal" sufijo=" TM" horizontal
                           altura={Math.max(130, datosGrafico.length * 26 + 24)} />

            <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
              <table className="datos" data-cuadro="reparto">
                <thead>
                  <tr>
                    <th>{EJES.find((e) => e.clave === eje)?.columna}</th>
                    <th className="num">Toneladas</th>
                    <th className="num">Participación</th>
                    {puedeVerCostos && <th className="num">Valor USD/TN</th>}
                    {puedeVerCostos && <th className="num">Valor total USD</th>}
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {grupos.map((g) => {
                    const pct = kgTotal > 0 ? (g.kg / kgTotal) * 100 : 0;
                    const a = abrir(g);
                    return (
                      <tr key={`${g.especie}|${g.familia}|${g.etiqueta}`}>
                        <td><Link href={a.href} className="enlace-dato">{g.etiqueta}</Link></td>
                        <td className="num"><strong>{tm(g.kg)}</strong> TM</td>
                        <td className="num" style={{ minWidth: '7rem' }}>
                          <Barra porcentaje={pct} tono="marca" />
                          <span style={{ fontSize: '.68rem', color: 'var(--tinta-3)' }}>{pct.toFixed(1)} %</span>
                        </td>
                        {puedeVerCostos && <td className="num" data-celda="usd-tn">{porTn(g.valor, g.kg)}</td>}
                        {puedeVerCostos && <td className="num" data-celda="usd-total">{dinero(g.valor, 'USD', 0)}</td>}
                        <td style={{ textAlign: 'right' }}>
                          <Link href={a.href} className="btn btn-sutil btn-chico">{a.texto} ›</Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="fila-total">
                    <td><strong>Total</strong></td>
                    <td className="num"><strong>{tm(kgTotal)}</strong> TM</td>
                    <td className="num">100 %</td>
                    {puedeVerCostos && <td className="num">{porTn(valorTotal, kgTotal)}</td>}
                    {puedeVerCostos && <td className="num"><strong>{dinero(valorTotal, 'USD', 0)}</strong></td>}
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}

        {puedeVerCostos && (
          <p className="pie-explicativo" style={{ padding: '.6rem 1rem .8rem' }}>
            <strong>Valor total</strong> = toneladas × costo promedio de cada pallet.{' '}
            <strong>Valor USD/TN</strong> = valor total ÷ toneladas: el costo promedio de la tonelada
            de ese grupo. Un grupo sin costo cargado sale con «—».
          </p>
        )}
      </Panel>
    </>
  );
}
