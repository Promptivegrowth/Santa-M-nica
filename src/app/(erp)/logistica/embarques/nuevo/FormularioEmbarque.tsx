'use client';

/**
 * ============================================================================
 *  PROGRAMAR UN EMBARQUE
 * ============================================================================
 *  PRIMERO EL PEDIDO, DESPUÉS LA BODEGA
 *
 *  Este formulario empezó pidiendo la bodega de salida antes que los pedidos,
 *  y estaba mal. Nadie piensa «hoy despacho desde Freeko»: piensa «tengo que
 *  sacar el pedido de AGI Trading». La bodega no es una decisión de partida,
 *  es una CONSECUENCIA de dónde quedó apartado el stock.
 *
 *  Así que ahora se eligen primero los pedidos y el sistema propone la bodega
 *  desde la que se puede cargar más. Se puede cambiar —a veces el contenedor
 *  ya está reservado en un terminal concreto y entonces sí manda la bodega—,
 *  pero el valor que llega puesto es el correcto casi siempre.
 *
 *  POR QUÉ UNA SOLA BODEGA Y NO VARIAS
 *  Porque un contenedor se arrima al muelle de UNA cámara y se carga ahí.
 *  Recorrer tres almacenes recogiendo pallets rompe la cadena de frío y
 *  multiplica movimientos y documentos. Lo que quede en otra bodega necesita
 *  un traslado antes, y esta pantalla lo dice con los kilos exactos para que
 *  se pueda decidir si compensa.
 *
 *  Un corte de red al guardar no borra el formulario (accionSegura): vuelve
 *  como un aviso arriba y lo escrito sigue ahí.
 * ============================================================================
 */
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Icono } from '@/components/estructura/Icono';
import { accionSegura } from '@/lib/accionSegura';
import {
  crearEmbarque, lineasParaEmbarcar,
  type DatosEmbarque, type PedidoEmbarcable, type LineaEmbarcable,
} from '../acciones';
import { consolidarEnBodega } from '@/app/(erp)/almacenes/traslados/acciones';
import { avisoSaltoPacking, normalizarNumeroPacking, problemaNumeroPacking, semanaIso } from '@/lib/numeroPacking';
import { EN_FRASE_DOCUMENTO, FORMATOS_DOCUMENTO, NOMBRE_DOCUMENTO } from '@/lib/documentosEmbarque';
import { subirDocumentoEmbarque } from '../subirDocumento';
import { CampoDestino, type OpcionDestino } from '@/components/ventas/CampoDestino';

const cifra = (n: number, d = 1) =>
  n.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d });

export function FormularioEmbarque({
  almacenes,
  destinos,
  transportistas,
  vehiculos,
  conductores,
  pedidos,
  hoy,
  noPuedeTrasladar = null,
  plPropuesto = null,
  sugerenciasOperador = [],
  puedeAgregarDestino = false,
}: {
  almacenes: { id: number; nombre: string }[];
  destinos: { id: number; puerto: string; pais: string }[];
  transportistas: { id: number; nombre: string }[];
  vehiculos: { id: number; placa: string; soat: string | null; revision: string | null }[];
  conductores: { id: number; nombre: string }[];
  pedidos: PedidoEmbarcable[];
  hoy: string;
  /**
   * Si el usuario no puede armar el traslado de consolidación, por qué. Lo
   * arman Gerencia, Operaciones o Almacén; a los demás el botón se les apaga
   * con la explicación (antes el servidor les respondía con un error).
   */
  noPuedeTrasladar?: string | null;
  /** El N.º de packing que propone la base («Observaciones ERP 4», 13). */
  plPropuesto?: string | null;
  /** Operadores logísticos ya usados, para sugerirlos. */
  sugerenciasOperador?: string[];
  /** «＋ Otro destino…» (Isaac 03/12): quien puede dar de alta destinos. */
  puedeAgregarDestino?: boolean;
}) {
  const router = useRouter();
  const [guardando, iniciar] = useTransition();
  const [listaDestinos, setListaDestinos] = useState<OpcionDestino[]>(
    () => destinos.map((x) => ({ id: x.id, nombre: x.puerto, pais: x.pais })));

  const [d, setD] = useState<DatosEmbarque>({
    fecha_programada: hoy,
    almacen_id: almacenes[0]?.id ?? 0,
    destino_id: null,
    tipo_despacho: 'exportacion',
    booking: '',
    naviera: '',
    transportista_id: null,
    vehiculo_id: null,
    conductor_id: null,
    observaciones: '',
    pedidos: [],
    semana_despacho: semanaIso(hoy),
    fecha_zarpe: null,
    operador_logistico: '',
    numero_packing: plPropuesto ?? '',
  });
  /** Si la semana se escribió a mano, ya no sigue a la fecha. */
  const [semanaTocada, setSemanaTocada] = useState(false);
  /*
   * LOS DOCUMENTOS AL PROGRAMAR (punto 08): «al programar, opción para subir
   * el packing list en PDF o Excel y la etiqueta». Se eligen aquí y se suben
   * en cuanto el embarque existe; si alguno falla, el embarque queda creado
   * y la ficha dice cuál volver a subir.
   */
  const [etiqueta, setEtiqueta] = useState<File | null>(null);
  const [packingDecl, setPackingDecl] = useState<File | null>(null);
  const [comentarioDocs, setComentarioDocs] = useState('');
  const [subiendoDocs, setSubiendoDocs] = useState<string | null>(null);

  const [problema, setProblema] = useState<{ mensaje: string; campo?: string } | null>(null);
  const [consolidando, iniciarConsolidacion] = useTransition();
  const [consolidado, setConsolidado] =
    useState<{ ok: boolean; texto: string; enlaces?: { id: number; numero: string }[] } | null>(null);

  function campo<K extends keyof DatosEmbarque>(k: K, v: DatosEmbarque[K]) {
    setD((p) => ({ ...p, [k]: v }));
    setProblema(null);
  }

  /** Si el usuario ya eligió bodega a mano, no se le vuelve a mover. */
  const [bodegaTocada, setBodegaTocada] = useState(false);

  /* ----------------------------------------------------------------------
     QUÉ SALE DE CADA PROFORMA (observaciones de octubre, punto 13)
     ----------------------------------------------------------------------
     Al marcar un pedido se traen sus productos: lo pedido, lo que ya va en
     otros embarques, el saldo y lo apartado por SKU —el que de verdad se
     apartó, que puede ser un equivalente—. Se propone sacar lo apartado en la
     bodega de salida, sin pasar del saldo. Se puede bajar: eso es un despacho
     parcial, y lo que no sale queda pendiente para el próximo embarque.
     ---------------------------------------------------------------------- */
  const [lineas, setLineas] = useState<LineaEmbarcable[]>([]);
  /** TM que salen, por «línea-SKU». Texto, para poder dejar el campo vacío mientras se escribe. */
  const [cantidades, setCantidades] = useState<Record<string, string>>({});
  const [tocadas, setTocadas] = useState<Set<string>>(new Set());
  const clave = (l: LineaEmbarcable) => `${l.pedido_linea_id}-${l.sku_presentacion_id}`;
  const idsElegidos = d.pedidos.join(',');

  useEffect(() => {
    let vigente = true;
    const ids = idsElegidos ? idsElegidos.split(',').map(Number) : [];
    accionSegura(() => lineasParaEmbarcar(ids)).then((ls) => { if (vigente && Array.isArray(ls)) setLineas(ls); });
    return () => { vigente = false; };
  }, [idsElegidos]);

  /** Lo que se propone sacar: lo apartado en la bodega de salida, sin pasar del saldo. */
  const propuesta = (l: LineaEmbarcable) => {
    const enBodega = l.bodegas.filter((b) => b.almacen_id === d.almacen_id).reduce((t, b) => t + b.kg, 0);
    return Math.max(0, Math.min(enBodega, l.por_programar_kg)) / 1000;
  };
  const tmDe = (l: LineaEmbarcable) => {
    const k = clave(l);
    return tocadas.has(k) ? Number(cantidades[k] || 0) : propuesta(l);
  };

  function alternarPedido(id: number) {
    setD((p) => {
      const yaEstaba = p.pedidos.includes(id);
      const siguiente = yaEstaba
        ? p.pedidos.filter((x) => x !== id)
        : [...p.pedidos, id];

      /*
       * Al marcar el PRIMER pedido se propone la bodega donde tiene más kilos
       * apartados: es la que permite cargar más sin trasladar nada. Solo se
       * propone si el usuario no eligió una a mano, y solo con el primero:
       * cambiarle la bodega al marcar el cuarto pedido sería desconcertante.
       */
      if (!yaEstaba && p.pedidos.length === 0 && !bodegaTocada) {
        const pedido = pedidos.find((x) => x.id === id);
        const mayor = pedido?.bodegas?.[0];
        if (mayor) return { ...p, pedidos: siguiente, almacen_id: mayor.almacen_id };
      }
      return { ...p, pedidos: siguiente };
    });
    setProblema(null);
  }

  /* El aviso del vehículo se calcula aquí para verlo al elegirlo, sin esperar
     a guardar. El servidor lo vuelve a comprobar: esto es comodidad. */
  const vehiculo = vehiculos.find((v) => v.id === d.vehiculo_id);
  const vencidos = vehiculo
    ? [
        vehiculo.soat && vehiculo.soat < d.fecha_programada ? 'el SOAT' : null,
        vehiculo.revision && vehiculo.revision < d.fecha_programada ? 'la revisión técnica' : null,
      ].filter(Boolean)
    : [];

  const elegidos = pedidos.filter((p) => d.pedidos.includes(p.id));
  const tmElegidas = elegidos.reduce((s, p) => s + p.tm_reservadas, 0);

  /* Lo que de verdad se podrá cargar: solo lo que está en la bodega elegida. */
  const tmCargables = elegidos.reduce(
    (total, p) => total + p.bodegas
      .filter((b) => b.almacen_id === d.almacen_id)
      .reduce((k, b) => k + b.kg, 0) / 1000,
    0
  );
  const nombreBodega = almacenes.find((a) => a.id === d.almacen_id)?.nombre ?? 'la bodega elegida';

  /*
   * Cuántos kilos de los pedidos elegidos hay en CADA bodega. Con eso se sabe
   * cuál conviene, y se puede enseñar la comparación en vez de obligar a
   * deducirla de los chips uno por uno.
   */
  const kgPorBodega = new Map<number, number>();
  for (const p of elegidos) {
    for (const b of p.bodegas) {
      kgPorBodega.set(b.almacen_id, (kgPorBodega.get(b.almacen_id) ?? 0) + b.kg);
    }
  }
  const opcionesBodega = [...kgPorBodega.entries()]
    .map(([almacen_id, kg]) => ({
      almacen_id, kg,
      nombre: almacenes.find((a) => a.id === almacen_id)?.nombre ?? '—',
    }))
    .sort((a, b) => b.kg - a.kg);
  const mejorBodega = opcionesBodega[0];

  /** Lo que se quedaría en otra bodega y necesitaría un traslado. */
  const tmVaradas = tmElegidas - tmCargables;

  /**
   * Arma los traslados que hacen falta para poder cargarlo todo desde la
   * bodega elegida. Es la salida al problema, no solo el aviso de que existe.
   */
  function consolidar() {
    setConsolidado(null);
    iniciarConsolidacion(async () => {
      const r = await accionSegura(() => consolidarEnBodega(d.pedidos, d.almacen_id));
      setConsolidado({
        ok: r.ok,
        texto: r.mensaje,
        enlaces: r.ok ? r.traslados.map((t) => ({ id: t.id, numero: t.numero })) : undefined,
      });
    });
  }

  function enviar(e: React.FormEvent) {
    e.preventDefault();
    setProblema(null);
    iniciar(async () => {
      const r = await accionSegura(() => crearEmbarque({
        ...d,
        numero_packing_propuesto: plPropuesto,
        lineas: lineas
          .filter((l) => d.pedidos.includes(l.pedido_id))
          .map((l) => ({ pedido_linea_id: l.pedido_linea_id, sku_presentacion_id: l.sku_presentacion_id, cantidad_kg: Math.round(tmDe(l) * 1000 * 1000) / 1000 }))
          .filter((l) => l.cantidad_kg > 0),
      }));
      if (!r.ok) { setProblema({ mensaje: r.mensaje, campo: 'campo' in r ? r.campo : undefined }); return; }

      //  Los documentos elegidos, ahora que el embarque existe.
      const fallidos: string[] = [];
      for (const [tipo, archivo] of [['etiqueta', etiqueta], ['packing_declarado', packingDecl]] as const) {
        if (!archivo) continue;
        setSubiendoDocs(`Subiendo ${EN_FRASE_DOCUMENTO[tipo]}…`);
        const s = await subirDocumentoEmbarque(r.id, tipo, archivo, comentarioDocs || null);
        if (!s.ok) fallidos.push(s.mensaje);
      }
      setSubiendoDocs(null);
      if (fallidos.length) {
        //  El embarque ya está: se avisa y se va a la ficha, donde se vuelve a subir.
        window.alert(`El embarque ${r.numero} quedó programado, pero no se pudo subir: ${fallidos.join(' · ')}. Súbalo desde «Documentos del embarque» en su ficha.`);
      }

      /*
       * Se va a la FICHA del embarque, no a la lista.
       *
       * Volver a la lista dejaba al usuario buscando entre 190 embarques el
       * que acababa de crear —y la lista ordena por fecha, así que uno para
       * mañana queda al fondo—. Además, el paso siguiente es crearle el
       * contenedor, y eso se hace justamente en su ficha.
       */
      router.push(`/logistica/embarques/${r.id}`);
      router.refresh();
    });
  }

  const error = (n: string) => (problema?.campo === n ? 'si' : undefined);
  const problemaPl = (d.numero_packing ?? '').trim() ? problemaNumeroPacking(d.numero_packing) : null;

  return (
    <form className="form-maestro" onSubmit={enviar}>
      {problema && (
        <div className="ficha-aviso ficha-aviso-critico" role="alert">
          <Icono nombre="alerta" tamano={17} />
          <span>{problema.mensaje}</span>
        </div>
      )}

      <fieldset className="form-bloque">
        <legend>Qué pedidos van en este embarque</legend>

        {pedidos.length === 0 ? (
          <p className="form-pista" style={{ marginTop: 0 }}>
            No hay pedidos con stock apartado esperando embarque. Aparte stock desde la pestaña de
            cobertura de un pedido y vuelva.
          </p>
        ) : (
          <>
            <p className="form-pista" style={{ marginTop: 0, marginBottom: '.6rem' }}>
              Marque los pedidos que salen. La bodega de abajo se propone sola según dónde esté
              su mercadería.
              <br />
              <b>Cubierto</b> compara lo apartado con lo que pidió el cliente: al 50 % todavía le
              falta la mitad por conseguir. Se puede embarcar igual —eso es un{' '}
              <b>despacho parcial</b>— y el resto sale en el próximo.
            </p>

            <div className="tabla-envoltorio">
              <table className="datos">
                <thead>
                  <tr>
                    <th></th>
                    <th>Proforma</th>
                    <th>Cliente</th>
                    <th>Destino</th>
                    <th>
                      Dónde está lo apartado
                      <small>al marcar, dice cuál sube</small>
                    </th>
                    <th className="num">
                      Pidió
                      <small>el cliente</small>
                    </th>
                    <th className="num">
                      Apartado
                      <small>en total</small>
                    </th>
                    <th className="num">
                      Cubierto
                      <small>de lo que pidió</small>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pedidos.map((p) => {
                    const cobertura = (p.tm_reservadas / (p.tm_pedidas || 1)) * 100;
                    const elegido = d.pedidos.includes(p.id);

                    /*
                     * Los kilos que SÍ se pueden cargar en este embarque son
                     * solo los que están en la bodega de salida. El resto
                     * necesita un traslado antes, y más vale saberlo ahora que
                     * el día de la carga con el contenedor esperando.
                     */
                    const enEstaBodega = p.bodegas
                      .filter((b) => b.almacen_id === d.almacen_id)
                      .reduce((k, b) => k + b.kg, 0);
                    const fuera = p.bodegas.filter((b) => b.almacen_id !== d.almacen_id);

                    return (
                      <tr key={p.id} data-elegido={elegido ? 'si' : 'no'}>
                        <td>
                          <input type="checkbox" checked={elegido}
                                 onChange={() => alternarPedido(p.id)}
                                 aria-label={`Incluir ${p.numero}`} />
                        </td>
                        <td className="mono">{p.numero}</td>
                        <td style={{ fontSize: '.78rem' }}>{p.cliente}</td>
                        <td style={{ fontSize: '.78rem' }}>{p.destino}</td>
                        <td style={{ fontSize: '.74rem' }}>
                          {/*
                            Los chips solo se marcan como «sube» o «se queda»
                            cuando ESA fila está elegida. Antes se marcaban
                            todas contra la bodega por defecto, que era la
                            primera alfabéticamente y casi nunca tenía nada:
                            la tabla entera salía tachada antes de que el
                            usuario hiciera nada, y parecía que no funcionaba.
                          */}
                          {p.bodegas.length === 0 ? '—' : p.bodegas.map((b) => {
                            const cargable = b.almacen_id === d.almacen_id;
                            return (
                              <span key={b.almacen_id} className="bodega-chip"
                                    data-aqui={!elegido ? 'neutro' : cargable ? 'si' : 'no'}
                                    title={!elegido
                                      ? `${cifra(b.kg / 1000, 2)} TM apartadas en ${b.nombre}`
                                      : cargable
                                        ? 'Está en la bodega de salida: sube al contenedor'
                                        : 'Está en otra bodega: no sube a este contenedor'}>
                                {b.nombre} · {cifra(b.kg / 1000, 2)} TM
                                {elegido && <i>{cargable ? 'sube' : 'se queda'}</i>}
                              </span>
                            );
                          })}
                          {elegido && fuera.length > 0 && (
                            <span className="bodega-aviso">
                              Suben {cifra(enEstaBodega / 1000, 2)} TM desde {nombreBodega}.
                            </span>
                          )}
                        </td>
                        <td className="num mono">{cifra(p.tm_pedidas)} TM</td>
                        <td className="num mono">{cifra(p.tm_reservadas)} TM</td>
                        <td className="num mono"
                            style={{ color: cobertura >= 99 ? 'var(--ok)' : 'var(--atencion)' }}>
                          {cifra(cobertura, 0)} %
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {elegidos.length > 0 && (
              <div className="decision">
                <div className="decision-cab">
                  <strong>Desde qué bodega conviene salir</strong>
                  <span>
                    {elegidos.length} pedido{elegidos.length === 1 ? '' : 's'} ·{' '}
                    {cifra(tmElegidas, 2)} TM apartadas en total
                  </span>
                </div>

                {/*
                  Cada bodega con lo que se cargaría desde ella. Elegir es un
                  clic aquí, no bajar al desplegable: esta es LA decisión de
                  la pantalla y merece estar donde se toma.
                */}
                <ul className="decision-bodegas">
                  {opcionesBodega.map((o) => {
                    const pct = tmElegidas > 0 ? (o.kg / 1000 / tmElegidas) * 100 : 0;
                    const activa = o.almacen_id === d.almacen_id;
                    return (
                      <li key={o.almacen_id}>
                        <button type="button" data-activa={activa ? 'si' : 'no'}
                                onClick={() => { setBodegaTocada(true); campo('almacen_id', o.almacen_id); }}>
                          <span className="dec-nombre">{o.nombre}</span>
                          <span className="dec-kg">{cifra(o.kg / 1000, 2)} TM</span>
                          <span className="dec-barra">
                            <i style={{ width: `${Math.max(3, pct)}%` }} />
                          </span>
                          <span className="dec-pct">{cifra(pct, 0)} %</span>
                          {activa && <span className="dec-marca">Elegida</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {/* ══════ QUÉ SALE DE CADA PROFORMA (punto 13) ══════ */}
                <div className="embarque-lineas" data-bloque="embarque-lineas">
                  <div className="decision-cab">
                    <strong>Qué sale de cada proforma</strong>
                    <span>Se propone lo apartado en {nombreBodega}. Bájelo para un despacho parcial.</span>
                  </div>
                  <div className="tabla-envoltorio">
                    <table className="datos">
                      <thead>
                        <tr>
                          <th>Proforma</th>
                          <th>Producto pedido</th>
                          <th>SKU apartado</th>
                          <th className="num">Pedido</th>
                          <th className="num">En otros embarques</th>
                          <th className="num">Apartado</th>
                          <th className="num">Sale ahora (TM)</th>
                          <th className="num">Queda pendiente</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lineas.filter((l) => d.pedidos.includes(l.pedido_id)).map((l) => {
                          const k = clave(l);
                          //  Una línea puede tener dos SKU apartados: el saldo es de la LÍNEA.
                          const saleLinea = lineas.filter((x) => x.pedido_linea_id === l.pedido_linea_id).reduce((t, x) => t + tmDe(x), 0);
                          const pendiente = Math.max(0, l.por_programar_kg / 1000 - saleLinea);
                          const excede = saleLinea * 1000 > l.por_programar_kg + 0.5;
                          return (
                            <tr key={k} data-linea={k} data-alerta={excede ? 'si' : 'no'}>
                              <td className="mono">{pedidos.find((p) => p.id === l.pedido_id)?.numero}</td>
                              <td style={{ fontSize: '.74rem' }}>{l.producto}</td>
                              <td style={{ fontSize: '.74rem' }}>
                                {l.reservado_kg > 0 ? l.sku : <span style={{ color: 'var(--tinta-3)' }}>Sin apartar</span>}
                                {l.equivalente && <> <span className="pill pill-atencion">Equivalente</span></>}
                              </td>
                              <td className="num mono">{cifra(l.pedido_kg / 1000, 3)}</td>
                              <td className="num mono">{l.programado_kg > 0 ? cifra(l.programado_kg / 1000, 3) : '—'}</td>
                              <td className="num mono">{cifra(l.reservado_kg / 1000, 3)}</td>
                              <td className="num">
                                <input className="campo form-mini" type="number" min="0" step="0.001"
                                       name={`sale-${k}`}
                                       value={tocadas.has(k) ? cantidades[k] ?? '' : String(Math.round(propuesta(l) * 1000) / 1000)}
                                       onChange={(e) => {
                                         setTocadas((t) => new Set(t).add(k));
                                         setCantidades((c) => ({ ...c, [k]: e.target.value }));
                                         setProblema(null);
                                       }} />
                                {excede && <><br /><span className="pill pill-critico">Más que el saldo</span></>}
                              </td>
                              <td className="num mono" data-pendiente={pendiente.toFixed(3)}>{cifra(pendiente, 3)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {tmVaradas > 0.005 ? (
                  <div className="decision-falta">
                    <p>
                      <b>Quedan {cifra(tmVaradas, 2)} TM en otra bodega.</b> El contenedor se carga
                      en una sola —{nombreBodega}—, así que cuando el camión esté en el muelle esos
                      kilos seguirán donde están. Dos salidas, las dos válidas:
                    </p>
                    <div className="decision-opciones">
                      <div>
                        <b>Despachar parcial</b>
                        <small>
                          Salen {cifra(tmCargables, 2)} TM ahora y el resto en el próximo embarque.
                          Es lo normal cuando son pocos kilos: mover mercadería cuesta un camión y
                          medio día.
                        </small>
                        <span className="decision-nada">No hay que hacer nada: siga programando.</span>
                      </div>
                      <div>
                        <b>Consolidar primero</b>
                        <small>
                          Junta esas {cifra(tmVaradas, 2)} TM en {nombreBodega} y sale todo en un
                          solo contenedor. Compensa cuando son toneladas.
                        </small>
                        <button type="button" className="btn btn-secundario btn-chico" data-accion="consolidar-nuevo"
                                onClick={consolidar} disabled={consolidando || !!noPuedeTrasladar}
                                title={noPuedeTrasladar ?? undefined}>
                          <Icono nombre="traslados" tamano={14} />
                          {consolidando ? 'Armando…' : `Armar el traslado de ${cifra(tmVaradas, 2)} TM`}
                        </button>
                        {noPuedeTrasladar && (
                          <span className="decision-nada" data-motivo="consolidar">{noPuedeTrasladar}</span>
                        )}
                      </div>
                    </div>

                    {consolidado && (
                      <div className={`ficha-aviso ${consolidado.ok ? 'ficha-aviso-info' : 'ficha-aviso-critico'}`}
                           role={consolidado.ok ? 'status' : 'alert'}>
                        <Icono nombre="alerta" tamano={16} />
                        <span>
                          {consolidado.texto}
                          {consolidado.enlaces?.length ? (
                            <>
                              {' '}
                              {consolidado.enlaces.map((t) => (
                                <Link key={t.id} href={`/almacenes/traslados/${t.id}`}
                                      style={{ marginInlineEnd: '.5rem' }}>
                                  {t.numero}
                                </Link>
                              ))}
                            </>
                          ) : null}
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="decision-completo">
                    <Icono nombre="ingresos" tamano={15} />
                    Todo lo apartado está en {nombreBodega}: suben las {cifra(tmCargables, 2)} TM
                    completas.
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </fieldset>

      <fieldset className="form-bloque">
        <legend>Cuándo y hacia dónde</legend>
        <div className="form-rejilla">
          <label className="form-campo">
            <span>Fecha de despacho <b className="req">*</b></span>
            <input className="campo" type="date" name="fecha_programada" value={d.fecha_programada} data-error={error('fecha_programada')}
                   onChange={(e) => {
                     const f = e.target.value;
                     setD((p) => ({ ...p, fecha_programada: f, semana_despacho: semanaTocada ? p.semana_despacho : semanaIso(f) }));
                     setProblema(null);
                   }} required />
            <small>El día que sale de la bodega. La fecha real se anota al despachar.</small>
          </label>

          {/* «Observaciones ERP 4», 07: la semana y el zarpe son dos datos distintos. */}
          <label className="form-campo">
            <span>Semana de despacho</span>
            <input className="campo mono" type="number" name="semana_despacho" min={1} max={53} value={d.semana_despacho ?? ''}
                   data-error={error('semana_despacho')}
                   onChange={(e) => { setSemanaTocada(true); campo('semana_despacho', e.target.value ? Number(e.target.value) : null); }} />
            <small>Sale sola de la fecha (semana {semanaIso(d.fecha_programada) ?? '—'}); cámbiela si se programa por semana.</small>
          </label>

          <label className="form-campo">
            <span>Fecha de zarpe</span>
            <input className="campo" type="date" name="fecha_zarpe" value={d.fecha_zarpe ?? ''} min={d.fecha_programada || undefined}
                   data-error={error('fecha_zarpe') ?? (d.fecha_zarpe && d.fecha_zarpe < d.fecha_programada ? 'si' : undefined)}
                   onChange={(e) => campo('fecha_zarpe', e.target.value || null)} />
            <small>
              {d.fecha_zarpe && d.fecha_zarpe < d.fecha_programada
                ? 'No puede ser antes del despacho: el contenedor sale de la bodega antes de que zarpe la nave.'
                : 'Cuándo zarpa la nave. Lo despachado jueves o viernes suele zarpar el lunes.'}
            </small>
          </label>

          {/* «Observaciones ERP 4», 13: el N.º de packing de la casa, propuesto y editable. */}
          <label className="form-campo">
            <span>N.º de packing</span>
            <input className="campo mono" name="numero_packing" maxLength={30} value={d.numero_packing ?? ''}
                   data-error={error('numero_packing') ?? (problemaPl ? 'si' : undefined)}
                   onChange={(e) => campo('numero_packing', e.target.value.toUpperCase())}
                   onBlur={(e) => campo('numero_packing', normalizarNumeroPacking(e.target.value))}
                   placeholder="PL POT1124" />
            <small data-aviso-pl>
              {problemaPl
                ?? avisoSaltoPacking(d.numero_packing ?? '', plPropuesto)
                ?? (!(d.numero_packing ?? '').trim()
                  ? 'Sin N.º de packing: se le puede asignar después.'
                  : normalizarNumeroPacking(d.numero_packing) === normalizarNumeroPacking(plPropuesto)
                    ? 'Propuesto por el sistema; escriba el real si es otro.'
                    : 'Escrito a mano.')}
            </small>
          </label>

          <label className="form-campo">
            <span>Tipo</span>
            <select className="campo" value={d.tipo_despacho}
                    onChange={(e) => campo('tipo_despacho', e.target.value as DatosEmbarque['tipo_despacho'])}>
              <option value="exportacion">Exportación</option>
              <option value="mercado_nacional">Mercado nacional</option>
              <option value="traslado">Traslado</option>
            </select>
          </label>

          <label className="form-campo">
            <span>Bodega de salida <b className="req">*</b></span>
            <select className="campo" value={d.almacen_id || ''} data-error={error('almacen_id')}
                    onChange={(e) => { setBodegaTocada(true); campo('almacen_id', Number(e.target.value)); }}
                    required>
              {almacenes.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nombre}
                  {kgPorBodega.get(a.id)
                    ? ` — ${cifra((kgPorBodega.get(a.id) ?? 0) / 1000, 2)} TM cargables`
                    : ''}
                </option>
              ))}
            </select>
            <small>
              {elegidos.length === 0
                ? 'Se propone sola al elegir el primer pedido, según dónde esté su stock.'
                : mejorBodega && mejorBodega.almacen_id !== d.almacen_id
                  ? `Desde ${mejorBodega.nombre} se cargarían ${cifra(mejorBodega.kg / 1000, 2)} TM, más que desde aquí.`
                  : 'Es la bodega con más kilos cargables de los pedidos elegidos.'}
            </small>
          </label>

          {/* Isaac 03/12: con «＋ Otro destino…» para agregar puertos sin salir de aquí. */}
          <CampoDestino
            destinos={listaDestinos}
            valor={d.destino_id ?? ''}
            onChange={(id) => campo('destino_id', id === '' ? null : id)}
            onAgregado={(x) => setListaDestinos((xs) => (xs.some((y) => y.id === x.id) ? xs : [...xs, x].sort((a, b) => a.nombre.localeCompare(b.nombre))))}
            etiqueta={<>Destino {d.tipo_despacho === 'exportacion' && <b className="req">*</b>}</>}
            vacio="Sin especificar"
            puedeAgregar={puedeAgregarDestino}
            dataError={error('destino_id')}
          />

          <label className="form-campo">
            <span>Booking</span>
            <input className="campo mono" value={d.booking ?? ''} maxLength={40}
                   onChange={(e) => campo('booking', e.target.value)} placeholder="LMM000000" />
          </label>

          <label className="form-campo">
            <span>Naviera</span>
            <input className="campo" value={d.naviera ?? ''} maxLength={60}
                   onChange={(e) => campo('naviera', e.target.value)} placeholder="COSCO, Maersk…" />
          </label>

          {/* «Observaciones ERP 4», 11. */}
          <label className="form-campo">
            <span>Operador logístico</span>
            <input className="campo" name="operador_logistico" maxLength={80} value={d.operador_logistico ?? ''} list="operadores-logisticos"
                   data-error={error('operador_logistico')}
                   onChange={(e) => campo('operador_logistico', e.target.value)} placeholder="Agente de carga" />
            <datalist id="operadores-logisticos">
              {sugerenciasOperador.map((o) => <option key={o} value={o} />)}
            </datalist>
          </label>
        </div>
      </fieldset>

      <fieldset className="form-bloque">
        <legend>Quién lo lleva</legend>
        <div className="form-rejilla">
          <label className="form-campo">
            <span>Transportista</span>
            <select className="campo" value={d.transportista_id ?? ''}
                    onChange={(e) => campo('transportista_id', e.target.value ? Number(e.target.value) : null)}>
              <option value="">Sin asignar</option>
              {transportistas.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
            </select>
          </label>

          <label className="form-campo">
            <span>Vehículo</span>
            <select className="campo" value={d.vehiculo_id ?? ''} data-error={error('vehiculo_id')}
                    onChange={(e) => campo('vehiculo_id', e.target.value ? Number(e.target.value) : null)}>
              <option value="">Sin asignar</option>
              {vehiculos.map((v) => <option key={v.id} value={v.id}>{v.placa}</option>)}
            </select>
          </label>

          <label className="form-campo">
            <span>Conductor</span>
            <select className="campo" value={d.conductor_id ?? ''}
                    onChange={(e) => campo('conductor_id', e.target.value ? Number(e.target.value) : null)}>
              <option value="">Sin asignar</option>
              {conductores.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </label>
        </div>

        {vencidos.length > 0 && (
          <div className="form-consecuencia local" style={{ borderColor: 'var(--critico)', background: 'var(--critico-suave)' }}>
            <Icono nombre="alerta" tamano={16} />
            <span>
              A <b>{vehiculo?.placa}</b> se le vence {vencidos.join(' y ')} antes del{' '}
              {d.fecha_programada}. Un camión sin documentos en regla no puede salir.
            </span>
          </div>
        )}
      </fieldset>

      <fieldset className="form-bloque">
        <legend>Observaciones</legend>
        <label className="form-campo form-campo-ancho">
          <span>Notas de este embarque</span>
          <input className="campo" value={d.observaciones ?? ''} maxLength={300}
                 onChange={(e) => campo('observaciones', e.target.value)}
                 placeholder="Instrucciones especiales, coordinaciones, lo que convenga dejar dicho" />
          <small>Sale en la ficha del embarque y en el calendario.</small>
        </label>
      </fieldset>

      <fieldset className="form-bloque" data-bloque="documentos-al-programar">
        <legend>Documentos (opcional)</legend>
        <p className="form-pista" style={{ marginTop: 0 }}>
          El modelo de etiqueta y el packing list que se declara al cliente / SANIPES. Se suben al programar;
          después, en la ficha del embarque, se pueden subir versiones nuevas y el packing real.
        </p>
        <div className="form-rejilla">
          <label className="form-campo">
            <span>{NOMBRE_DOCUMENTO.etiqueta}</span>
            <input className="campo" type="file" name="documento_etiqueta" accept={FORMATOS_DOCUMENTO.etiqueta.accept}
                   onChange={(e) => setEtiqueta(e.target.files?.[0] ?? null)} />
            <small>PDF, JPG o PNG, hasta 15 MB.</small>
          </label>
          <label className="form-campo">
            <span>{NOMBRE_DOCUMENTO.packing_declarado}</span>
            <input className="campo" type="file" name="documento_packing_declarado" accept={FORMATOS_DOCUMENTO.packing_declarado.accept}
                   onChange={(e) => setPackingDecl(e.target.files?.[0] ?? null)} />
            <small>PDF o Excel, hasta 15 MB.</small>
          </label>
          <label className="form-campo form-campo-ancho">
            <span>Comentario de los documentos</span>
            <input className="campo" name="comentario_documentos" maxLength={500} value={comentarioDocs}
                   onChange={(e) => setComentarioDocs(e.target.value)} placeholder="Por ejemplo: etiqueta aprobada por el cliente el 03/11" />
          </label>
        </div>
      </fieldset>

      <div className="form-acciones">
        <button type="submit" className="btn btn-primario" disabled={guardando || !!problemaPl}
                title={problemaPl ?? undefined}>
          <Icono nombre="embarques" tamano={15} />
          {subiendoDocs ?? (guardando ? 'Programando…' : 'Programar embarque')}
        </button>
      </div>
    </form>
  );
}
