'use client';

/**
 * ============================================================================
 *  APARTAR STOCK PARA UNA LÍNEA DEL PEDIDO
 * ============================================================================
 *  Este es el eslabón que faltaba entre «el cliente aceptó» y «el producto
 *  sale de cámara». Hasta ahora el pedido se quedaba en 0 % de avance para
 *  siempre, porque no había manera de apartar nada.
 *
 *  CÓMO ESTÁ PENSADO
 *  Se abre desde la línea que se quiere cubrir. El sistema trae los lotes que
 *  sirven —del mismo producto, con saldo disponible— y los ordena por
 *  antigüedad: primero lo más viejo, que es lo que se tiene que ir antes para
 *  que no se venza en cámara. Ese criterio hoy lo aplica almacén de memoria.
 *
 *  Al elegir un lote se propone apartar lo que falte, o lo que quede en ese
 *  pallet si es menos. La cifra se puede corregir, pero el valor que llega
 *  puesto es el correcto en el 90 % de los casos.
 *
 *  POR QUÉ SE ELIGE EL LOTE A MANO Y NO LO DECIDE EL SISTEMA
 *  Porque la elección tiene criterio que el programa no conoce: puede convenir
 *  sacar de la bodega desde la que sale el contenedor para no pagar un
 *  traslado, aunque no sea el más antiguo. El sistema ordena y avisa; decide
 *  la persona.
 *
 *  VARIOS A LA VEZ (085, «Observaciones ERP 4» punto 06)
 *  Cada pallet tiene su casilla: se marcan varios —también equivalentes, con
 *  la casilla «Incluir SKU equivalentes» encendida— y «Apartar los N
 *  marcados» los aparta juntos, en el orden de la tabla, tomando de cada uno
 *  lo que falte. Debajo se ve cuánto suman y cuánto cubren antes de apartar.
 * ============================================================================
 */
import { useEffect, useRef, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Icono } from '@/components/estructura/Icono';
import {
  crearReserva, lotesParaLinea, apartarTodoDisponible, apartarSeleccionados,
  type LoteCandidato, type OpcionesDeLinea,
} from '@/app/(erp)/almacenes/reservas/acciones';
import { accionSegura } from '@/lib/accionSegura';

const cifra = (n: number, d = 0) =>
  n.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d });

/**
 * La fila de cobertura completa: los datos de la línea y, debajo, el panel
 * para apartar.
 *
 * POR QUÉ LA FILA ENTERA Y NO SOLO UN BOTÓN
 * El panel mide más de lo que cabe en una celda. Metido en la última columna,
 * estiraba esa columna y empujaba todas las demás: la tabla dejaba de leerse
 * justo cuando más falta hacía. Ahora el panel va en una fila propia que ocupa
 * todo el ancho, debajo de la línea a la que pertenece.
 */
export function FilaCobertura({
  pedidoLineaId,
  producto,
  puede,
  columnas,
  celdas,
}: {
  pedidoLineaId: number;
  producto: string;
  puede: boolean;
  /** Cuántas columnas tiene la tabla, para que la fila del panel las abarque. */
  columnas: number;
  /** Las celdas de datos de la línea, ya renderizadas en el servidor. */
  celdas: React.ReactNode;
}) {
  const router = useRouter();
  const [cargando, iniciarCarga] = useTransition();
  const [guardando, iniciarGuardado] = useTransition();

  const [opciones, setOpciones] = useState<OpcionesDeLinea | null>(null);
  const [elegido, setElegido] = useState<LoteCandidato | null>(null);
  const [kilos, setKilos] = useState(0);
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'mal'; texto: string } | null>(null);
  /*
   * SKU EQUIVALENTES (observaciones de octubre, punto 10). Apagado, se ofrece
   * solo el SKU pedido, como siempre. Encendido, también los pallets de la
   * misma especie y el mismo corte con otra presentación o formato; al
   * apartar uno, queda registrado qué se pidió y qué se apartó.
   */
  const [equivalentes, setEquivalentes] = useState(false);
  /* 085 · Los pallets marcados para apartar juntos (clave lote-almacén). */
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const clave = (l: LoteCandidato) => `${l.lote_id}-${l.almacen_id}`;
  /*
   * Dany (01/12): «poder seleccionar el almacén que sale el despacho». Se
   * elige el lugar de salida (Santa Mónica junta sus cámaras; Freeko, Depsa…
   * uno cada uno) y la lista, lo marcado y «Apartar de los N» quedan en ese.
   */
  const [lugar, setLugar] = useState('');
  const lugares = [...new Map((opciones?.candidatos ?? []).map((l) => [l.lugar, 0])).keys()].map((nombre) => {
    const de = (opciones?.candidatos ?? []).filter((l) => l.lugar === nombre);
    return { nombre, pallets: de.length, kg: de.reduce((t, l) => t + l.disponible_kg, 0) };
  });
  const visibles = (opciones?.candidatos ?? []).filter((l) => !lugar || l.lugar === lugar);
  function marcar(l: LoteCandidato, si: boolean) {
    setMarcados((previo) => {
      const nuevo = new Set(previo);
      if (si) nuevo.add(clave(l)); else nuevo.delete(clave(l));
      return nuevo;
    });
    setAviso(null);
  }

  /*
   * Isaac (01/12): «sigue fallando el scroll hacia abajo, debería dejar fijo lo
   * comprometido en los pallets». La lista en su propio recuadro no bastaba: el
   * recuadro era más alto que su pantalla, había que bajar la página y la barra
   * se iba por arriba. Ahora la lista va con la página (un solo scroll) y, en
   * cuanto la barra de arriba sale de la vista y la lista sigue en pantalla, la
   * misma barra aparece FIJA abajo, con la suma y el botón de apartar. Va por
   * portal a <body>: dentro de la tabla de cobertura (overflow-x) ni sticky ni
   * fixed son fiables.
   */
  const refBarra = useRef<HTMLDivElement>(null);
  const refLista = useRef<HTMLDivElement>(null);
  const refFlota = useRef<HTMLDivElement>(null);
  const remedir = useRef<() => void>(() => {});
  const ultimo = useRef<{ left: number; width: number; bottom: number; alto: number } | null>(null);
  /* bottom: al llegar al final de la lista la barra se queda pegada a ella (como un sticky) y no tapa lo que sigue. */
  const [flotante, setFlotante] = useState<{ left: number; width: number; bottom: number; alto: number } | null>(null);
  const hayLista = !!opciones && visibles.length > 0;
  useEffect(() => {
    ultimo.current = null;
    if (!hayLista) return;
    let cuadro = 0;
    const medir = () => {
      cuadro = 0;
      const barra = refBarra.current?.getBoundingClientRect();
      const lista = refLista.current?.getBoundingClientRect();
      if (!barra || !lista) { setFlotante(null); return; }
      const ventana = window.innerHeight;
      const alto = refFlota.current?.offsetHeight ?? 72;
      // La barra de arriba ya no se ve y la lista sigue en pantalla. Al final de la lista la barra
      // va pegada a ella, en su hueco, y sube con ella: se comporta como un sticky de verdad.
      const mostrar = barra.bottom < 8 && lista.bottom > 0 && lista.top < ventana;
      if (!mostrar) { if (ultimo.current) { ultimo.current = null; setFlotante(null); pedir(); } return; }
      const left = Math.max(lista.left, 0);
      const width = Math.min(lista.right, window.innerWidth) - left;
      const bottom = Math.max(0, ventana - lista.bottom);
      const p = ultimo.current;
      if (p && p.left === left && p.width === width && p.bottom === bottom && p.alto === alto) return;
      ultimo.current = { left, width, bottom, alto };
      setFlotante(ultimo.current);
      // Al aparecer, la barra cambia el hueco bajo la lista: se vuelve a medir con la página ya movida.
      pedir();
    };
    const pedir = () => { if (!cuadro) cuadro = requestAnimationFrame(medir); };
    // En captura: así se entera aunque lo que desplace sea un contenedor y no la ventana.
    document.addEventListener('scroll', pedir, { capture: true, passive: true });
    window.addEventListener('resize', pedir);
    remedir.current = pedir;
    pedir();
    return () => {
      document.removeEventListener('scroll', pedir, { capture: true });
      window.removeEventListener('resize', pedir);
      if (cuadro) cancelAnimationFrame(cuadro);
      setFlotante(null);
    };
  }, [hayLista]);
  // Marcar o desmarcar cambia el alto de la barra (una o dos líneas): se vuelve a medir.
  useEffect(() => { remedir.current(); }, [marcados, guardando]);

  function abrir(conEquivalentes = equivalentes) {
    setAviso(null);
    iniciarCarga(async () => {
      //  Un corte de red vuelve como aviso aquí, sin romper la pantalla (076).
      const datos = await accionSegura(() => lotesParaLinea(pedidoLineaId, conEquivalentes));
      if ('sinConexion' in datos) { setAviso({ tipo: 'mal', texto: datos.mensaje }); return; }
      setOpciones(datos);
      setElegido(null);
      setKilos(0);
      setMarcados(new Set());
    });
  }

  /**
   * 085 · Aparta los pallets marcados, en el orden de la tabla. El servidor
   * vuelve a leer cuánto queda en cada uno y valida cada pallet como si se
   * apartara de a uno.
   */
  function apartarMarcados() {
    if (!opciones) return;
    setAviso(null);
    const elegidos = visibles
      .filter((l) => marcados.has(clave(l)))
      .map((l) => ({ lote_id: l.lote_id, almacen_id: l.almacen_id }));
    iniciarGuardado(async () => {
      const r = await accionSegura(() => apartarSeleccionados(pedidoLineaId, elegidos, equivalentes));
      if ('sinConexion' in r) { setAviso({ tipo: 'mal', texto: r.mensaje }); return; }
      setAviso({
        tipo: r.apartados > 0 ? 'ok' : 'mal',
        texto: r.fallos.length ? `${r.mensaje} No se pudo con: ${r.fallos.join(' · ')}` : r.mensaje,
      });
      setElegido(null);
      setMarcados(new Set());
      router.refresh();
      const nuevas = await accionSegura(() => lotesParaLinea(pedidoLineaId, equivalentes));
      if (!('sinConexion' in nuevas)) setOpciones(nuevas);
    });
  }

  function elegir(lote: LoteCandidato) {
    setElegido(lote);
    // Se propone lo que falte, o lo que quede en el pallet si es menos.
    const propuesto = Math.min(opciones?.faltaKg ?? 0, lote.disponible_kg);
    setKilos(Math.round(propuesto * 10) / 10);
    setAviso(null);
  }

  /**
   * Aparta de todos los pallets de una vez, del más antiguo al más nuevo.
   *
   * Es el mismo criterio que aplicaría alguien haciéndolo a mano cuatro veces
   * seguidas, así que hacerlo a mano solo añade clics y ocasiones de saltarse
   * uno.
   */
  function apartarTodo() {
    setAviso(null);
    iniciarGuardado(async () => {
      const r = await accionSegura(() => apartarTodoDisponible(pedidoLineaId, lugar || undefined));
      if ('sinConexion' in r) { setAviso({ tipo: 'mal', texto: r.mensaje }); return; }
      setAviso({
        tipo: r.apartados > 0 ? 'ok' : 'mal',
        texto: r.fallos.length ? `${r.mensaje} No se pudo con: ${r.fallos.join(' · ')}` : r.mensaje,
      });
      setElegido(null);
      setMarcados(new Set());
      router.refresh();
      const nuevas = await accionSegura(() => lotesParaLinea(pedidoLineaId, equivalentes));
      if (!('sinConexion' in nuevas)) setOpciones(nuevas);
    });
  }

  function apartar() {
    if (!elegido) return;
    setAviso(null);

    iniciarGuardado(async () => {
      const r = await accionSegura(() => crearReserva({
        pedido_linea_id: pedidoLineaId,
        lote_id: elegido.lote_id,
        almacen_id: elegido.almacen_id,
        // Los bultos se derivan del peso: apartar «medio bulto» no existe en
        // cámara, así que se redondea hacia arriba al bulto completo.
        bultos: Math.max(1, Math.ceil(kilos / elegido.kg_por_bulto)),
        peso_neto_kg: kilos,
        equivalente: elegido.equivalente,
      }));

      if (!r.ok) { setAviso({ tipo: 'mal', texto: r.mensaje }); return; }

      setAviso({ tipo: 'ok', texto: r.mensaje });
      setElegido(null);
      setMarcados(new Set());
      router.refresh();
      // Se recargan los candidatos: el disponible acaba de cambiar.
      const datos = await accionSegura(() => lotesParaLinea(pedidoLineaId, equivalentes));
      if (!('sinConexion' in datos)) setOpciones(datos);
    });
  }

  /** La barra de lo marcado: arriba de la lista, o fija abajo (flota) al bajar por la lista. */
  function barraMarcados(flota: boolean) {
    if (!opciones) return null;
    const lista = visibles.filter((l) => marcados.has(clave(l)));
    const suma = lista.reduce((s, l) => s + l.disponible_kg, 0);
    const cubre = Math.min(suma, opciones.faltaKg);
    const eq = lista.filter((l) => l.equivalente).length;
    if (lista.length === 0) {
      return (
        <div className="reservar-confirma" data-bloque={flota ? undefined : 'marcados'} data-marcados="0">
          <div className="reservar-campo">
            <span>
              <b>Ningún pallet marcado</b> · faltan <b>{cifra(opciones.faltaKg)} kg</b> por apartar
            </span>
            {!flota && <small>Marque los pallets en la lista: aquí verá cuánto suman y cuánto cubren.</small>}
          </div>
        </div>
      );
    }
    return (
      <div className="reservar-confirma" data-bloque={flota ? undefined : 'marcados'}>
        <div className="reservar-campo">
          <span>
            <b data-marcados={lista.length}>{lista.length} pallet{lista.length === 1 ? '' : 's'} marcado{lista.length === 1 ? '' : 's'}</b>
            {eq > 0 && <> · <span className="pill pill-atencion">{eq} equivalente{eq === 1 ? '' : 's'}</span></>}
            {' · '}{cifra(suma)} kg disponibles · cubren <b data-cubre={Math.round(cubre)}>{cifra(cubre)} kg</b> de los {cifra(opciones.faltaKg)} que faltan
          </span>
          {!flota && <small>
            Se aparta en el orden de la tabla, tomando de cada pallet lo que falte.
            {suma > opciones.faltaKg + 0.001 ? ' Sobra stock marcado: el último pallet se aparta en parte y los que no hagan falta no se tocan.' : ''}
          </small>}
        </div>
        <div className="acciones-fila">
          <button type="button" className="btn btn-primario" data-accion="apartar-marcados"
                  onClick={apartarMarcados} disabled={guardando || opciones.faltaKg <= 0}>
            <Icono nombre="reservas" tamano={15} />
            {guardando ? 'Apartando…' : `Apartar los ${lista.length} marcado${lista.length === 1 ? '' : 's'}`}
          </button>
          <button type="button" className="btn btn-sutil" onClick={() => setMarcados(new Set())} disabled={guardando}>
            Desmarcar
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <tr data-abierta={opciones ? 'si' : 'no'} data-linea={pedidoLineaId}>
        {celdas}
        <td>
          {puede && (
            <button
              type="button"
              className="btn btn-secundario btn-chico"
              onClick={opciones ? () => setOpciones(null) : () => abrir()}
              disabled={cargando}
            >
              <Icono nombre="reservas" tamano={14} />
              {cargando ? 'Buscando…' : opciones ? 'Cerrar' : 'Apartar stock'}
            </button>
          )}
        </td>
      </tr>

      {(aviso || opciones) && (
        <tr className="fila-panel">
          <td colSpan={columnas}>
            {aviso && (
              <div
                className={`ficha-aviso ${aviso.tipo === 'ok' ? 'ficha-aviso-info' : 'ficha-aviso-critico'} reservar-mensaje`}
                role={aviso.tipo === 'ok' ? 'status' : 'alert'}
              >
                <Icono nombre="alerta" tamano={16} />
                <span>{aviso.texto}</span>
              </div>
            )}

            {opciones && (
              <div className="reservar">
                <div className="reservar-cab">
                  <strong>{producto || opciones.producto}</strong>
                  <span>
                    Pedidas {cifra(opciones.pedidoKg / 1000, 2)} TM ·{' '}
                    {opciones.faltaKg > 0
                      ? <b className="falta">faltan {cifra(opciones.faltaKg)} kg por apartar</b>
                      : <b className="cubierta">línea cubierta al 100 %</b>}
                  </span>
                </div>

                <label className="reservar-equivalentes">
                  <input type="checkbox" name="equivalentes" checked={equivalentes} disabled={cargando}
                         onChange={(e) => { setEquivalentes(e.target.checked); abrir(e.target.checked); }} />
                  <span>
                    Incluir <b>SKU equivalentes</b> · misma especie y mismo corte, otra presentación o formato, y los
                    equivalentes declarados en la ficha del producto (por ejemplo Filete B ↔ Filete L-P).
                    Queda registrado qué se pidió y qué se apartó.
                  </span>
                </label>

                {opciones.aviso && (
                  <p className="reservar-aviso">
                    <Icono nombre="alerta" tamano={15} />
                    <span>{opciones.aviso}</span>
                  </p>
                )}

                {lugares.length > 1 && (
                  <label className="form-campo reservar-lugar" data-campo="almacen-salida">
                    <span>Almacén de salida</span>
                    <select className="campo" name="almacen_salida" value={lugar} disabled={guardando}
                            onChange={(e) => { setLugar(e.target.value); setMarcados(new Set()); setElegido(null); }}>
                      <option value="">Todos los almacenes ({opciones.candidatos.length} pallets)</option>
                      {lugares.map((x) => (
                        <option key={x.nombre} value={x.nombre}>
                          {x.nombre} · {x.pallets} pallet{x.pallets === 1 ? '' : 's'} · {cifra(x.kg / 1000, 2)} TM
                        </option>
                      ))}
                    </select>
                    <small>Solo se ven y se apartan pallets del almacén desde donde sale el despacho.</small>
                  </label>
                )}

                {opciones.candidatos.length > 0 && visibles.length === 0 ? (
                  <p className="reservar-vacio">
                    No hay pallets disponibles de este producto en {lugar}. Elija otro almacén de salida o «Todos».
                  </p>
                ) : opciones.candidatos.length === 0 ? (
                  //  Si hay del mismo código en otra presentación, ya lo dice el aviso de arriba.
                  opciones.aviso?.includes('equivalentes') ? null : <p className="reservar-vacio">
                    No hay lotes de este producto con saldo disponible en ninguna bodega.
                    Esta línea no se puede cubrir hasta que entre producción, se libere una
                    reserva vencida o calidad levante un bloqueo.
                  </p>
                ) : (
                  <>
                    <div className="reservar-atajo">
                      <p className="reservar-pista">
                        Los lotes salen ordenados del <b>más antiguo al más nuevo</b>: lo que lleva
                        más tiempo en cámara es lo que conviene sacar primero.{' '}
                        {visibles.length > 1 && (
                          <>Una línea casi nunca se cubre con un solo pallet: se va tomando de varios.</>
                        )}
                      </p>
                      {visibles.length > 1 && (
                        <button type="button" className="btn btn-primario btn-chico"
                                onClick={apartarTodo} disabled={guardando}>
                          <Icono nombre="reservas" tamano={14} />
                          {guardando
                            ? 'Apartando…'
                            : `Apartar de los ${visibles.length} pallets${lugar ? ` de ${lugar}` : ''}`}
                        </button>
                      )}
                    </div>

                    {/*
                      085 · Lo marcado: cuánto suma, cuánto cubre, y el botón.
                      Isaac (30/11): «que quede fijo para saber la cantidad exacta que
                      se separa». Antes era sticky dentro del contenedor de la tabla de
                      cobertura, que desplaza en horizontal y anulaba el sticky: al bajar
                      se perdía. Ahora está siempre encima de la lista (también sin
                      marcados) y, al bajar por la lista, se repite fija abajo (01/12).
                    */}
                    <div ref={refBarra}>{barraMarcados(false)}</div>
                    {flotante && createPortal(
                      <div ref={refFlota} className="reservar reservar-flotante" data-bloque="marcados-flotante"
                           style={{ left: flotante.left, width: flotante.width, bottom: flotante.bottom }}>
                        {barraMarcados(true)}
                      </div>,
                      document.body,
                    )}
                    {/* La lista va con la página: al bajar, la barra de lo marcado se queda fija abajo.
                        Mientras flota, la lista deja debajo su hueco para que no tape los últimos pallets. */}
                    <div ref={refLista} className="tabla-envoltorio" data-bloque="lista-pallets"
                         style={{ border: 'none', borderRadius: 0, paddingBottom: flotante ? flotante.alto : 0 }}>
                      <table className="datos">
                        <thead>
                          <tr>
                            <th style={{ width: '1.8rem' }}>
                              {/* 085 · Marcar o desmarcar todos los de la tabla. */}
                              <input type="checkbox" name="marcar_todos" aria-label="Marcar todos los pallets"
                                     checked={visibles.length > 0 && visibles.every((l) => marcados.has(clave(l)))}
                                     disabled={guardando || opciones.faltaKg <= 0}
                                     onChange={(e) => setMarcados(e.target.checked ? new Set(visibles.map(clave)) : new Set())} />
                            </th>
                            <th>Pallet</th>
                            <th>SKU</th>
                            <th>Almacén</th>
                            <th className="num">Producido</th>
                            <th className="num">Meses</th>
                            <th className="num">Disponible</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibles.map((l) => {
                            const elegidoAqui =
                              elegido?.lote_id === l.lote_id && elegido?.almacen_id === l.almacen_id;
                            return (
                              <tr key={`${l.lote_id}-${l.almacen_id}`}
                                  data-elegido={elegidoAqui ? 'si' : 'no'}
                                  data-marcado={marcados.has(clave(l)) ? 'si' : 'no'}
                                  data-equivalente={l.equivalente ? 'si' : 'no'}>
                                <td>
                                  <input type="checkbox" name="marcar_pallet" aria-label={`Marcar el pallet ${l.codigo_pallet}`}
                                         checked={marcados.has(clave(l))} disabled={guardando || opciones.faltaKg <= 0}
                                         onChange={(e) => marcar(l, e.target.checked)} />
                                </td>
                                <td className="mono">{l.codigo_pallet}</td>
                                <td style={{ fontSize: '.74rem' }}>
                                  {/* Isaac (01/12): de qué producto es el equivalente y en qué se diferencia de lo pedido. */}
                                  {l.equivalente ? <span className="pill pill-atencion">Equivalente</span> : l.sku}
                                  {l.equivalente && (
                                    <span className="reservar-equivalente-detalle" data-celda="equivalente">
                                      <b>{l.producto_detalle}</b>
                                      <span>{l.presentacion_detalle}</span>
                                      {l.diferencia && <span className="reservar-diferencia">{l.diferencia}</span>}
                                    </span>
                                  )}
                                </td>
                                <td style={{ fontSize: '.78rem' }}>{l.almacen}</td>
                                <td className="num mono" style={{ fontSize: '.74rem' }}>
                                  {l.fecha_produccion.slice(0, 10).split('-').reverse().join('/')}
                                </td>
                                <td className="num"
                                    style={{ color: l.meses >= 12 ? 'var(--atencion)' : undefined }}>
                                  {cifra(l.meses, 1)}
                                </td>
                                <td className="num"><strong>{cifra(l.disponible_kg)} kg</strong></td>
                                <td>
                                  <button type="button" className="btn btn-sutil btn-chico"
                                          onClick={() => elegir(l)}>
                                    {elegidoAqui ? 'Elegido' : 'Elegir'}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                  </>
                )}

                {elegido && (
                  <div className="reservar-confirma">
                    <div className="reservar-campo">
                      <label htmlFor={`kg-${pedidoLineaId}`}>
                        Kilos a apartar del pallet <b className="mono">{elegido.codigo_pallet}</b>
                        {elegido.equivalente && <> · <span className="pill pill-atencion">SKU equivalente: {elegido.producto_detalle} · {elegido.presentacion_detalle}</span></>}
                      </label>
                      <input
                        id={`kg-${pedidoLineaId}`}
                        className="campo mono"
                        type="number"
                        min={0}
                        max={Math.min(elegido.disponible_kg, opciones.faltaKg)}
                        step={0.1}
                        value={kilos}
                        onChange={(e) => setKilos(Number(e.target.value))}
                      />
                      <small>
                        Tope: {cifra(Math.min(elegido.disponible_kg, opciones.faltaKg))} kg
                        {elegido.disponible_kg < opciones.faltaKg
                          ? ' (es lo que queda en el pallet)'
                          : ' (es lo que falta por cubrir)'}
                        {' · '}
                        {/* Se enseña la conversión para que nadie la haga a mano */}
                        {Math.max(1, Math.ceil(kilos / elegido.kg_por_bulto))} bultos de{' '}
                        {cifra(elegido.kg_por_bulto, 1)} kg
                      </small>
                    </div>

                    <div className="acciones-fila">
                      <button type="button" className="btn btn-primario" onClick={apartar}
                              disabled={guardando || !(kilos > 0)}>
                        <Icono nombre="guardar" tamano={15} />
                        {guardando ? 'Apartando…' : 'Apartar'}
                      </button>
                      <button type="button" className="btn btn-sutil" onClick={() => setElegido(null)}
                              disabled={guardando}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
