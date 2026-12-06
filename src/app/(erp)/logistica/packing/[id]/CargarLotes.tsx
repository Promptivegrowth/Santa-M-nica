'use client';

/**
 * ============================================================================
 *  CARGAR PALLETS EN EL CONTENEDOR
 * ============================================================================
 *  Antes de repartir sacos en el plano hay que decir QUÉ pallets se van a
 *  cargar. Se ofrecen los que sirven: con saldo disponible y sin bloqueo de
 *  calidad.
 *
 *  DE TODOS LOS ALMACENES (Dany, 28/11)
 *  «Que la lista sea todo el stock de la familia de todos los almacenes, con
 *  dos filtros (por almacén y por cámara) y un buscador, para seleccionar más
 *  rápido.» Un contenedor que sale de Cámara 03 se completa con pallets de
 *  Cámara 01, 02 o de Freeko: antes solo se veía la bodega del embarque. La
 *  lista arranca con la familia de los pedidos (NUCAS, por ejemplo); cada
 *  pallet sale de su almacén y el despacho lo descuenta de ahí (095).
 *
 *  Los bultos que se proponen salen del peso DISPONIBLE, no del físico: parte
 *  del pallet puede estar apartada para otro pedido.
 * ============================================================================
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Icono } from '@/components/estructura/Icono';
import { accionSegura } from '@/lib/accionSegura';
import './despachar.css';
import {
  lotesCargables, agregarLoteAlPacking, quitarLotesDelPacking,
  type LoteCargable, type Cargables,
} from '../acciones';
import { dividirPallet } from '@/app/(erp)/almacenes/lotes/acciones';
import { numeroDePallet } from '@/lib/palletPartes';

const cifra = (n: number, d = 0) =>
  n.toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d });

/** Cómo se lee el motivo de una diferencia al despachar (075). */
const MOTIVO_TEXTO: Record<string, string> = {
  muestreo: 'Muestreo',
  merma: 'Sacos dañados / merma',
  no_entro: 'No entró en el contenedor',
  otro: 'Otro',
};

/** «Las del pedido» en el filtro de familia: la lista arranca así. */
const DEL_PEDIDO = '__pedido';
/** Cuántas filas se pintan como mucho: con el buscador se llega al resto. */
const TOPE_FILAS = 300;

/** Un pallet puede tener saldo en dos almacenes: la clave lleva los dos. */
const claveDe = (l: LoteCargable) => `${l.lote_id}@${l.almacen_id}`;
/** Para buscar «33042» o «j23 26» sin importar espacios ni mayúsculas. */
const plano = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '');

export type PalletCargado = {
  lote_id: number;
  pallet: string;
  producto: string;
  /** De qué almacén sale (095). */
  almacen: string;
  /** Lo que hay en el contenedor; ya despachado, lo que SALIÓ. */
  bultos: number;
  peso: number;
  /** Lo que se cargó: distinto de lo de arriba solo si al despachar salió otra cosa. */
  bultos_cargados: number;
  peso_cargado: number;
  motivo: string | null;
  detalle: string | null;
  /** Si Calidad lo bloqueó después de cargarlo, por qué. */
  bloqueo: string | null;
};

const fechaCorta = (iso: string) => iso.slice(0, 10).split('-').reverse().slice(0, 2).join('/');

/** El código del pallet y, si se armó en varias fechas, cada parte debajo (Dany, 28/11). */
function CeldaPallet({ l }: { l: LoteCargable }) {
  return (
    <td className="mono">
      {l.codigo_pallet}
      {l.partes && (
        <span className="cargar-partes" title="Pallet armado en varias fechas: se carga entero, con todas sus partes">
          {l.partes.map((p) => (
            <span key={p.lote_id}>{p.codigo_pallet} · {cifra(p.bultos_disponibles)} b · {fechaCorta(p.fecha_produccion)}</span>
          ))}
        </span>
      )}
    </td>
  );
}

/** Un fallo de red no rompe la pantalla: vuelve como un resultado más (accionSegura). */
const conRed = <T,>(f: () => Promise<T>) => accionSegura(f);

export function CargarLotes({
  packingId,
  cargados,
  puede,
  despachado = false,
}: {
  packingId: number;
  cargados: PalletCargado[];
  puede: boolean;
  /** Ya salió: se enseña lo cargado contra lo que salió. */
  despachado?: boolean;
}) {
  const router = useRouter();
  const [cargando, iniciarCarga] = useTransition();
  const [guardando, iniciarGuardado] = useTransition();

  const [datos, setDatos] = useState<Cargables | null>(null);
  const [elegido, setElegido] = useState<LoteCargable | null>(null);
  const [bultos, setBultos] = useState(0);
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'mal'; texto: string } | null>(null);
  /* Dividir el pallet al cargar solo una parte (12/11). */
  const [dividir, setDividir] = useState(true);
  const [codigoNuevo, setCodigoNuevo] = useState('');
  const parcial = !!elegido && bultos > 0 && bultos < elegido.bultos_disponibles;
  /* Se ofrece dividir cuando el corte cae a mitad de un lote. En un pallet de
     varias fechas, si los bultos son justo partes enteras, no hace falta. */
  const pideDivision = parcial && !!elegido && (() => {
    let s = 0;
    for (const p of elegido.partes ?? [elegido]) { s += p.bultos_disponibles; if (s >= bultos) return s > bultos; }
    return false;
  })();

  /* Los filtros de Dany: familia, almacén, cámara y el buscador. */
  const [familia, setFamilia] = useState(DEL_PEDIDO);
  const [operador, setOperador] = useState('');
  const [camara, setCamara] = useState('');
  const [busca, setBusca] = useState('');
  /* Los marcados para cargar enteros de una vez. */
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  /* Los cargados marcados para quitarlos de una vez (Dany, 05/12). */
  const [aQuitar, setAQuitar] = useState<Set<number>>(new Set());

  const candidatos = datos?.lotes ?? null;

  /** Trae la lista otra vez, sin tocar los filtros. */
  async function recargar() {
    const r = await conRed(() => lotesCargables(packingId));
    if ('mensaje' in r) { setAviso({ tipo: 'mal', texto: r.mensaje }); return; }
    setDatos(r);
    setMarcados(new Set());
  }

  function abrir() {
    setAviso(null);
    iniciarCarga(async () => {
      const r = await conRed(() => lotesCargables(packingId));
      if ('mensaje' in r) { setAviso({ tipo: 'mal', texto: r.mensaje }); return; }
      setDatos(r);
      setElegido(null);
      setMarcados(new Set());
      setFamilia(r.familiasDelEmbarque.length ? DEL_PEDIDO : '');
    });
  }

  function elegir(l: LoteCargable) {
    setElegido(l);
    setBultos(l.bultos_disponibles);
    setAviso(null);
  }

  function agregar() {
    if (!elegido) return;
    setAviso(null);
    const kg = bultos * elegido.kg_por_bulto;
    if (elegido.partes) { agregarPartes(elegido, bultos); return; }
    iniciarGuardado(async () => {
      /* Reunión del 12/11 · Dany divide «en pleno despacho»: si sale solo una
         parte del pallet, esos sacos se arman en un pallet NUEVO con su
         número, y es ese el que entra al contenedor. Lo que queda en el
         original es su saldo. Primero se divide; si falla, no se carga nada. */
      let loteId = elegido.lote_id;
      let previo = '';
      if (parcial && dividir) {
        const d = await conRed(() => dividirPallet({
          lote_id: elegido.lote_id, almacen_id: elegido.almacen_id, bultos, peso_kg: kg,
          codigo_nuevo: codigoNuevo, detalle: 'Al cargar el contenedor',
        }));
        if (!d.ok) { setAviso({ tipo: 'mal', texto: d.mensaje }); return; }
        loteId = d.lote_nuevo_id;
        previo = d.mensaje + ' ';
      }
      const r = await conRed(() => agregarLoteAlPacking(packingId, loteId, bultos, kg, elegido.almacen_id));
      setAviso({ tipo: r.ok ? 'ok' : 'mal', texto: previo + r.mensaje });
      if (previo) router.refresh();
      setCodigoNuevo('');
      if (r.ok) {
        setElegido(null);
        router.refresh();
        await recargar();
      }
    });
  }

  /**
   * Un pallet armado en varias fechas (Dany, 28/11): cada parte es un lote y
   * entra al contenedor como tal. Si sale solo una parte del pallet, se toma
   * de la parte más antigua primero (FIFO); la parte que queda a medias se
   * divide con el N° nuevo, igual que un pallet de una sola fecha (12/11).
   */
  function agregarPartes(l: LoteCargable, cuantos: number) {
    iniciarGuardado(async () => {
      let resta = cuantos;
      const fallos: string[] = [];
      let previo = '';
      for (const p of l.partes ?? [l]) {
        if (resta <= 0) break;
        const b = Math.min(resta, p.bultos_disponibles);
        const kg = b === p.bultos_disponibles ? p.kg_disponibles : b * p.kg_por_bulto;
        let loteId = p.lote_id;
        if (b < p.bultos_disponibles && dividir) {
          const d = await conRed(() => dividirPallet({
            lote_id: p.lote_id, almacen_id: p.almacen_id, bultos: b, peso_kg: kg,
            codigo_nuevo: codigoNuevo, detalle: 'Al cargar el contenedor',
          }));
          if (!d.ok) { fallos.push(`${p.codigo_pallet}: ${d.mensaje}`); break; }
          loteId = d.lote_nuevo_id;
          previo = d.mensaje + ' ';
        }
        const r = await conRed(() => agregarLoteAlPacking(packingId, loteId, b, kg, p.almacen_id));
        if (!r.ok) { fallos.push(`${p.codigo_pallet}: ${r.mensaje}`); break; }
        resta -= b;
      }
      setCodigoNuevo('');
      const cargados = cuantos - resta;
      setAviso(fallos.length
        ? { tipo: 'mal', texto: `${previo}${cargados > 0 ? `Se cargaron ${cifra(cargados)} bultos de ${l.codigo_pallet}. ` : ''}No se pudo con ${fallos.join(' · ')}` }
        : { tipo: 'ok', texto: `${previo}${l.codigo_pallet}: ${cifra(cargados)} bultos al contenedor. Ahora repártalos en el plano de estiba.` });
      setElegido(null);
      router.refresh();
      await recargar();
    });
  }

  /** Quita del contenedor uno o varios lotes (las partes de un mismo pallet). */
  /** Quita uno o varios pallets; cada fila trae todas sus partes (lotes). */
  function quitar(filas: { lote_id: number; partes?: { lote_id: number }[] }[]) {
    setAviso(null);
    const lotes = filas.flatMap((l) => (l.partes ?? [l]).map((p) => p.lote_id));
    iniciarGuardado(async () => {
      const r = await conRed(() => quitarLotesDelPacking(packingId, lotes, filas.length));
      setAviso({ tipo: r.ok ? 'ok' : 'mal', texto: r.mensaje });
      if (r.ok) {
        setAQuitar(new Set());
        router.refresh();
        if (datos) await recargar();
      }
    });
  }

  /**
   * Carga de una vez una lista de pallets, cada uno con todo su disponible.
   *
   * Sirve para los apartados (el caso normal: si alguien ya decidió qué
   * mercadería es de qué cliente, el contenedor lleva eso) y para los que Dany
   * marca en la lista. Hacerlo pallet por pallet solo añade clics.
   */
  function agregarVarios(lista: LoteCargable[]) {
    setAviso(null);
    iniciarGuardado(async () => {
      let bien = 0;
      const fallos: string[] = [];
      fuera: for (const l of lista) {
        //  Un pallet armado en varias fechas entra con todas sus partes.
        for (const p of l.partes ?? [l]) {
          const r = await conRed(() => agregarLoteAlPacking(
            packingId, p.lote_id, p.bultos_disponibles, p.kg_disponibles, p.almacen_id
          ));
          if (!r.ok) {
            fallos.push(`${p.codigo_pallet}: ${r.mensaje}`);
            if ('sinConexion' in r) break fuera;
            continue fuera;
          }
        }
        bien += 1;
      }
      setAviso({
        tipo: bien > 0 ? 'ok' : 'mal',
        texto: bien > 0
          ? `${bien} pallet${bien === 1 ? '' : 's'} cargado${bien === 1 ? '' : 's'}.` +
            (fallos.length ? ` No se pudo con: ${fallos.join(' · ')}` : ' Ahora repártalos en el plano de estiba.')
          : `No se pudo cargar ninguno. ${fallos.join(' · ')}`,
      });
      router.refresh();
      await recargar();
      setElegido(null);
    });
  }

  /* ---- Los filtros ---- */
  const familiasPedido = useMemo(() => datos?.familiasDelEmbarque ?? [], [datos]);
  const opciones = useMemo(() => {
    const todos = candidatos ?? [];
    const familias = [...new Set(todos.map((l) => l.familia).filter(Boolean))].sort();
    const operadores = [...new Set(todos.map((l) => l.operador))].sort((a, b) =>
      // Santa Mónica primero: es la planta.
      (a.startsWith('Santa') ? 0 : 1) - (b.startsWith('Santa') ? 0 : 1) || a.localeCompare(b));
    const camaras = [...new Set(todos
      .filter((l) => !operador || l.operador === operador)
      .map((l) => l.camara).filter(Boolean))].sort();
    return { familias, operadores, camaras };
  }, [candidatos, operador]);

  /** Almacén, cámara y buscador. */
  const pasaLugar = useMemo(() => {
    const texto = plano(busca.trim());
    return (l: LoteCargable) =>
      (!operador || l.operador === operador) &&
      (!camara || l.camara === camara) &&
      (!texto || plano(`${(l.partes ?? [l]).map((p) => p.codigo_pallet).join(' ')} ${l.producto} ${l.reservado_para ?? ''}`).includes(texto));
  }, [operador, camara, busca]);
  const pasaFamilia = (l: LoteCargable) =>
    familia === '' || (familia === DEL_PEDIDO ? familiasPedido.includes(l.familia) : l.familia === familia);

  /* Lo apartado para el embarque se ve aunque no sea de la familia elegida:
     es lo que hay que cargar. Almacén, cámara y buscador sí lo filtran. */
  const apartados = (candidatos ?? []).filter((l) => l.reservado_para && pasaLugar(l));
  const libresTodos = (candidatos ?? []).filter((l) => !l.reservado_para && !l.apartado_otro);
  const libres = libresTodos.filter((l) => pasaFamilia(l) && pasaLugar(l));
  const libresVistos = libres.slice(0, TOPE_FILAS);
  const kgFiltrados = libres.reduce((s, l) => s + l.kg_disponibles, 0);
  /* Dany 30/11: lo apartado para pedidos de OTROS embarques también se puede
     cargar; va en su propio grupo, debajo, para no confundirlo con lo libre. */
  const deOtros = (candidatos ?? []).filter((l) => !l.reservado_para && l.apartado_otro && pasaFamilia(l) && pasaLugar(l));
  const deOtrosVistos = deOtros.slice(0, TOPE_FILAS);

  const marcadosLista = (candidatos ?? []).filter((l) => !l.reservado_para && marcados.has(claveDe(l)));
  const kgMarcados = marcadosLista.reduce((s, l) => s + l.kg_disponibles, 0);

  /** Dónde está, como lo dice Dany: «Santa Mónica · Cámara 02», «Freeko». */
  const donde = (l: LoteCargable) => (l.camara ? `${l.operador} · ${l.camara}` : l.operador);
  /* Otra cámara de Santa Mónica NO es otra bodega (Dany, 28/11). */
  const deOtraBodega = (l: LoteCargable) => !!datos && !datos.bodegasEmbarque.includes(l.almacen_id);
  /* Sin la 095 en la base, lo de otra bodega se ve pero pide traslado antes. */
  const cargable = (l: LoteCargable) => !!datos && (datos.variosAlmacenes || !deOtraBodega(l));

  const vistosCargables = libresVistos.filter((l) => cargable(l));
  const todosVistosMarcados = vistosCargables.length > 0 && vistosCargables.every((l) => marcados.has(claveDe(l)));

  function marcar(l: LoteCargable) {
    setMarcados((m) => {
      const n = new Set(m);
      const k = claveDe(l);
      if (n.has(k)) n.delete(k); else n.add(k);
      return n;
    });
  }
  function marcarVistos() {
    setMarcados((m) => {
      const n = new Set(m);
      for (const l of vistosCargables) { if (todosVistosMarcados) n.delete(claveDe(l)); else n.add(claveDe(l)); }
      return n;
    });
  }
  function limpiarFiltros() {
    setFamilia(familiasPedido.length ? DEL_PEDIDO : '');
    setOperador('');
    setCamara('');
    setBusca('');
  }
  const conFiltros = operador || camara || busca || familia !== (familiasPedido.length ? DEL_PEDIDO : '');


  const totalBultos = cargados.reduce((s, l) => s + l.bultos, 0);
  const totalKg = cargados.reduce((s, l) => s + l.peso, 0);
  /* Ya despachado y con alguna diferencia: se enseña cargado contra salido (075). */
  const conDiferencias = despachado && cargados.some((l) => l.motivo);
  /* La columna de almacén solo si el contenedor lleva pallets de más de uno. */
  const variosAlmacenes = new Set(cargados.map((l) => l.almacen)).size > 1;
  /* Las partes de un mismo pallet (Dany, 28/11) se ven como una fila, mientras
     se carga; despachado, cada lote con lo que salió de él. */
  const filasCargadas = (() => {
    const grupos: PalletCargado[][] = [];
    const porClave = new Map<string, PalletCargado[]>();
    for (const l of cargados) {
      const n = despachado || l.bloqueo ? null : numeroDePallet(l.pallet);
      const g = n ? porClave.get(`${n}|${l.producto}|${l.almacen}`) : undefined;
      if (g) { g.push(l); continue; }
      grupos.push([l]);
      if (n) porClave.set(`${n}|${l.producto}|${l.almacen}`, grupos[grupos.length - 1]);
    }
    return grupos.map((g): PalletCargado & { partes?: PalletCargado[] } => {
      if (g.length === 1) return g[0];
      const suma = (c: 'bultos' | 'peso' | 'bultos_cargados' | 'peso_cargado') => g.reduce((s, p) => s + p[c], 0);
      return { ...g[0], bultos: suma('bultos'), peso: suma('peso'), bultos_cargados: suma('bultos_cargados'), peso_cargado: suma('peso_cargado'), partes: g };
    });
  })();

  const puedeQuitar = puede && !despachado;
  const filasAQuitar = filasCargadas.filter((l) => aQuitar.has(l.lote_id));
  const kgAQuitar = filasAQuitar.reduce((s, l) => s + l.peso, 0);
  const todosAQuitar = filasCargadas.length > 0 && filasAQuitar.length === filasCargadas.length;
  function marcarQuitar(loteId: number) {
    setAQuitar((m) => {
      const n = new Set(m);
      if (n.has(loteId)) n.delete(loteId); else n.add(loteId);
      return n;
    });
  }
  function quitarMarcados() {
    const n = filasAQuitar.length;
    if (n > 1 && !confirm(`¿Quitar ${n} pallets del contenedor (${cifra(kgAQuitar / 1000, 2)} TM)? El plano de estiba se reacomoda solo.`)) return;
    quitar(filasAQuitar);
  }

  return (
    <div className="cargar">
      <div className="cargar-barra">
        <span className="cargar-cifras">
          <b>{cargados.length}</b> pallet{cargados.length === 1 ? '' : 's'} ·{' '}
          <b>{cifra(totalBultos)}</b> bultos · <b>{cifra(totalKg / 1000, 2)}</b> TM
          {despachado ? (conDiferencias ? ' despachados' : ' · salió todo lo cargado') : ''}
        </span>
        {puedeQuitar && filasAQuitar.length > 0 && (
          <button type="button" className="btn btn-peligro-borde btn-chico" data-accion="quitar-marcados"
                  onClick={quitarMarcados} disabled={guardando} style={{ marginLeft: 'auto' }}>
            {guardando ? 'Quitando…'
              : `Quitar ${filasAQuitar.length} marcado${filasAQuitar.length === 1 ? '' : 's'} · ${cifra(kgAQuitar / 1000, 2)} TM`}
          </button>
        )}
        {puede && (
          <button type="button" className="btn btn-secundario btn-chico"
                  onClick={candidatos ? () => setDatos(null) : abrir} disabled={cargando}>
            <Icono nombre="mas" tamano={14} />
            {cargando ? 'Buscando…' : candidatos ? 'Cerrar' : 'Agregar pallet'}
          </button>
        )}
      </div>

      {aviso && (
        <div className={`ficha-aviso ${aviso.tipo === 'ok' ? 'ficha-aviso-info' : 'ficha-aviso-critico'}`}
             role={aviso.tipo === 'ok' ? 'status' : 'alert'}>
          <Icono nombre="alerta" tamano={16} />
          <span>{aviso.texto}</span>
        </div>
      )}

      {/* ---------- Los que ya están cargados ---------- */}
      {cargados.length === 0 ? (
        <p className="cargar-vacio">
          El contenedor está vacío. Agregue los pallets que van a salir y después repártalos en el
          plano de estiba.
        </p>
      ) : (
        <div className="tabla-envoltorio">
          <table className="datos" data-cuadro="pallets-cargados">
            <thead>
              <tr>
                {puedeQuitar && (
                  <th style={{ width: '2rem' }}>
                    <input type="checkbox" aria-label="Marcar todos para quitar" checked={todosAQuitar}
                           onChange={() => setAQuitar(todosAQuitar ? new Set() : new Set(filasCargadas.map((l) => l.lote_id)))} />
                  </th>
                )}
                <th>Pallet</th><th>Producto</th>
                {variosAlmacenes && <th>Sale de</th>}
                {conDiferencias ? (
                  <>
                    <th className="num">Cargado</th><th className="num">Despachado</th><th>Diferencia y motivo</th>
                  </>
                ) : (
                  <><th className="num">Bultos</th><th className="num">Peso</th></>
                )}
                {puede && <th></th>}
              </tr>
            </thead>
            <tbody>
              {filasCargadas.map((l) => (
                <tr key={l.lote_id} data-lote={l.lote_id} data-bloqueado={l.bloqueo ? 'si' : 'no'}
                    data-diferencia={l.motivo ? 'si' : 'no'} data-elegido={aQuitar.has(l.lote_id) ? 'si' : 'no'}>
                  {puedeQuitar && (
                    <td>
                      <input type="checkbox" aria-label={`Marcar ${l.pallet} para quitar`}
                             checked={aQuitar.has(l.lote_id)} onChange={() => marcarQuitar(l.lote_id)} />
                    </td>
                  )}
                  <td className="mono">
                    {l.pallet}
                    {l.partes && (
                      <span className="cargar-partes" title="Pallet armado en varias fechas">
                        {l.partes.map((p) => <span key={p.lote_id}>{p.pallet} · {cifra(p.bultos)} b</span>)}
                      </span>
                    )}
                    {l.bloqueo && (
                      <span className="marca-bloqueo" title={`Bloqueado por Calidad: ${l.bloqueo}. No puede salir.`}>
                        Bloqueado por Calidad
                      </span>
                    )}
                  </td>
                  <td style={{ fontSize: '.78rem' }}>
                    {l.producto}
                    {l.bloqueo && <span className="marca-diferencia" style={{ color: 'var(--critico)' }}>{l.bloqueo}: no puede salir.</span>}
                  </td>
                  {variosAlmacenes && <td style={{ fontSize: '.74rem' }}>{l.almacen}</td>}
                  {conDiferencias ? (
                    <>
                      <td className="num mono">{cifra(l.bultos_cargados)} b · {cifra(l.peso_cargado, 1)} kg</td>
                      <td className="num mono">{cifra(l.bultos)} b · {cifra(l.peso, 1)} kg</td>
                      <td style={{ fontSize: '.76rem' }}>
                        {l.motivo ? (
                          <>
                            <b>−{cifra(l.bultos_cargados - l.bultos)} b · −{cifra(l.peso_cargado - l.peso, 1)} kg</b>{' '}
                            {MOTIVO_TEXTO[l.motivo] ?? l.motivo}{l.detalle ? `: ${l.detalle}` : ''}
                          </>
                        ) : 'Salió todo'}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="num mono">{cifra(l.bultos)}</td>
                      <td className="num mono">{cifra(l.peso, 1)} kg</td>
                    </>
                  )}
                  {puede && (
                    <td>
                      <button type="button" className="btn btn-sutil btn-chico"
                              onClick={() => quitar([l])} disabled={guardando}>
                        Quitar
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ---------- Los candidatos ---------- */}
      {candidatos && (
        <div className="cargar-panel">
          {/* Los filtros de Dany, arriba de la lista. */}
          <div className="cargar-filtros" data-bloque="filtros-pallets">
            <label className="filtro-campo cargar-busca">
              <span>Buscar pallet</span>
              <input className="campo mono" type="search" value={busca} autoFocus
                     placeholder="N° de pallet, código o producto: 33042, J23 26…"
                     onChange={(e) => setBusca(e.target.value)} autoComplete="off" />
            </label>
            <label className="filtro-campo">
              <span>Familia</span>
              <select className="campo" value={familia} onChange={(e) => setFamilia(e.target.value)}>
                {familiasPedido.length > 0 && (
                  <option value={DEL_PEDIDO}>La del pedido: {familiasPedido.join(', ')}</option>
                )}
                <option value="">Todas las familias</option>
                {opciones.familias.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
            <label className="filtro-campo">
              <span>Almacén</span>
              <select className="campo" value={operador}
                      onChange={(e) => { setOperador(e.target.value); setCamara(''); }}>
                <option value="">Todos los almacenes</option>
                {opciones.operadores.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
            <label className="filtro-campo">
              <span>Cámara</span>
              <select className="campo" value={camara} onChange={(e) => setCamara(e.target.value)}
                      disabled={opciones.camaras.length === 0}>
                <option value="">{opciones.camaras.length ? 'Todas las cámaras' : 'Sin cámaras'}</option>
                {opciones.camaras.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            {conFiltros && (
              <button type="button" className="btn btn-sutil btn-chico" onClick={limpiarFiltros}>
                Limpiar filtros
              </button>
            )}
          </div>

          {datos && !datos.variosAlmacenes && (
            <p className="cargar-pista" data-bloque="aviso-otra-bodega">
              Se ve el stock de todos los almacenes. Los de la bodega del embarque se cargan directo (si sale de
              Santa Mónica, de cualquiera de sus tres cámaras). Los que están en <b>otra bodega</b> se cargan
              después de trasladarlos (Almacenes › Traslados).
            </p>
          )}

          {/*
            Dos grupos, y el orden no es estético: lo apartado para los pedidos
            de este embarque es lo que hay que cargar —alguien ya decidió que
            esa mercadería es de ese cliente—. El stock libre es para
            completar, y va debajo.
          */}
          {apartados.length > 0 && (
            <>
              <div className="cargar-grupo">
                <div>
                  <strong>Apartado para los pedidos de este embarque</strong>
                  <span>Es lo que corresponde cargar. Ya está comprometido con su cliente.</span>
                </div>
                {apartados.length > 1 && (
                  <button type="button" className="btn btn-primario btn-chico"
                          onClick={() => agregarVarios(apartados.filter(cargable))} disabled={guardando || !apartados.some(cargable)}>
                    <Icono nombre="packing" tamano={14} />
                    {guardando ? 'Cargando…' : `Cargar los ${apartados.filter(cargable).length}`}
                  </button>
                )}
              </div>

              <div className="tabla-envoltorio">
                <table className="datos">
                  <thead>
                    <tr>
                      <th>Pallet</th><th>Producto</th><th>Almacén</th><th>Para</th>
                      <th className="num">Apartado</th><th className="num">Bultos</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {apartados.map((l) => (
                      <tr key={claveDe(l)} data-elegido={elegido && claveDe(elegido) === claveDe(l) ? 'si' : 'no'}>
                        <CeldaPallet l={l} />
                        <td style={{ fontSize: '.76rem' }}>{l.producto}</td>
                        <td style={{ fontSize: '.74rem' }}>
                          {donde(l)}
                          {deOtraBodega(l) && <span className="cargar-otra" title="No es la bodega del embarque">otra bodega</span>}
                        </td>
                        <td style={{ fontSize: '.72rem', color: 'var(--acento)' }}>{l.reservado_para}</td>
                        <td className="num mono">
                          {cifra(l.kg_disponibles)} kg
                          {l.kg_apartado !== undefined && l.kg_apartado < l.kg_disponibles - 0.5 && (
                            <small style={{ display: 'block', fontSize: '.66rem', color: 'var(--tinta-3)' }}
                                   title="El pallet se carga entero: lo apartado para este pedido y lo libre del mismo pallet">
                              {cifra(l.kg_apartado)} apartados + {cifra(l.kg_disponibles - l.kg_apartado)} libres
                            </small>
                          )}
                        </td>
                        <td className="num mono">{cifra(l.bultos_disponibles)}</td>
                        <td>
                          {cargable(l) ? (
                            <button type="button" className="btn btn-sutil btn-chico" onClick={() => elegir(l)}>
                              {elegido && claveDe(elegido) === claveDe(l) ? 'Elegido' : 'Elegir'}
                            </button>
                          ) : <span className="cargar-otra">Trasládelo primero</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <div className="cargar-grupo">
            <div>
              <strong>Stock libre · {cifra(libres.length)} pallet{libres.length === 1 ? '' : 's'} · {cifra(kgFiltrados / 1000, 2)} TM</strong>
              <span>
                Sin apartar y sin bloqueo de calidad, de todos los almacenes, del <b>más antiguo al
                más nuevo</b>. Marque los que salen enteros y cárguelos de una vez, o elija uno para
                cargar solo una parte.
              </span>
            </div>
            {marcadosLista.length > 0 && (
              <button type="button" className="btn btn-primario btn-chico"
                      onClick={() => agregarVarios(marcadosLista)} disabled={guardando}>
                <Icono nombre="packing" tamano={14} />
                {guardando ? 'Cargando…'
                  : `Cargar ${marcadosLista.length} marcado${marcadosLista.length === 1 ? '' : 's'} · ${cifra(kgMarcados / 1000, 2)} TM`}
              </button>
            )}
          </div>

          {libres.length === 0 ? (
            <p className="cargar-vacio">
              {deOtros.length > 0
                ? 'Ningún pallet libre con esos filtros, pero hay pallets apartados para otros pedidos: están más abajo.'
                : libresTodos.length === 0
                ? 'No queda stock libre: o está todo apartado para otros pedidos, o bloqueado por calidad, o ya está en este contenedor.'
                : 'Ningún pallet libre con esos filtros. Pruebe con «Todas las familias» u otro almacén, o limpie el buscador.'}
            </p>
          ) : (
            <div className="tabla-envoltorio">
              <table className="datos" data-cuadro="stock-libre">
                <thead>
                  <tr>
                    <th style={{ width: '2rem' }}>
                      <input type="checkbox" aria-label="Marcar todos los de la lista"
                             checked={todosVistosMarcados} onChange={marcarVistos} />
                    </th>
                    <th>Pallet</th><th>Producto</th><th>Almacén</th>
                    <th className="num">Meses</th><th className="num">Disponible</th>
                    <th className="num">Bultos</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {libresVistos.map((l) => {
                    const k = claveDe(l);
                    return (
                      <tr key={k} data-elegido={(elegido && claveDe(elegido) === k) || marcados.has(k) ? 'si' : 'no'}>
                        <td>
                          <input type="checkbox" aria-label={`Marcar ${l.codigo_pallet}`}
                                 checked={marcados.has(k)} onChange={() => marcar(l)} disabled={!cargable(l)} />
                        </td>
                        <CeldaPallet l={l} />
                        <td style={{ fontSize: '.76rem' }}>{l.producto}</td>
                        <td style={{ fontSize: '.74rem', whiteSpace: 'nowrap' }}>
                          {donde(l)}
                          {deOtraBodega(l) && <span className="cargar-otra" title="No es la bodega del embarque">otra bodega</span>}
                        </td>
                        <td className="num" style={{ color: l.meses >= 12 ? 'var(--atencion)' : undefined }}>
                          {cifra(l.meses, 1)}
                        </td>
                        <td className="num mono">{cifra(l.kg_disponibles)} kg</td>
                        <td className="num mono">{cifra(l.bultos_disponibles)}</td>
                        <td>
                          {cargable(l) ? (
                            <button type="button" className="btn btn-sutil btn-chico" onClick={() => elegir(l)}>
                              {elegido && claveDe(elegido) === k ? 'Elegido' : 'Elegir'}
                            </button>
                          ) : (
                            <span className="cargar-pista" style={{ padding: 0, fontSize: '.7rem' }}
                                  title="El despacho sale de la bodega del embarque: traslade el pallet antes de cargarlo.">
                              Trasládelo primero
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {libres.length > TOPE_FILAS && (
                <p className="cargar-pista">
                  Se muestran los {TOPE_FILAS} más antiguos de {cifra(libres.length)}. Escriba el número
                  del pallet o use los filtros para llegar al que busca.
                </p>
              )}
            </div>
          )}

          {deOtros.length > 0 && (
            <>
              <div className="cargar-grupo" data-bloque="apartado-otros">
                <div>
                  <strong>Apartado para otros pedidos · {cifra(deOtros.length)} pallet{deOtros.length === 1 ? '' : 's'}</strong>
                  <span>
                    Comercial los apartó para el pedido de otro embarque. Si se cargan aquí, ese apartado
                    <b> pasa a este embarque</b> y al otro pedido le falta esa cantidad: avise a Comercial.
                  </span>
                </div>
              </div>
              <div className="tabla-envoltorio">
                <table className="datos" data-cuadro="apartado-otros">
                  <thead>
                    <tr>
                      <th style={{ width: '2rem' }}></th>
                      <th>Pallet</th><th>Producto</th><th>Almacén</th><th>Apartado para</th>
                      <th className="num">Disponible</th><th className="num">Bultos</th><th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {deOtrosVistos.map((l) => {
                      const k = claveDe(l);
                      return (
                        <tr key={k} data-elegido={(elegido && claveDe(elegido) === k) || marcados.has(k) ? 'si' : 'no'}>
                          <td>
                            <input type="checkbox" aria-label={`Marcar ${l.codigo_pallet}`}
                                   checked={marcados.has(k)} onChange={() => marcar(l)} disabled={!cargable(l)} />
                          </td>
                          <CeldaPallet l={l} />
                          <td style={{ fontSize: '.76rem' }}>{l.producto}</td>
                          <td style={{ fontSize: '.74rem', whiteSpace: 'nowrap' }}>
                            {donde(l)}
                            {deOtraBodega(l) && <span className="cargar-otra" title="No es la bodega del embarque">otra bodega</span>}
                          </td>
                          <td style={{ fontSize: '.72rem', color: 'var(--atencion)' }}>{l.apartado_otro}</td>
                          <td className="num mono">
                            {cifra(l.kg_disponibles)} kg
                            {l.kg_otro !== undefined && l.kg_otro < l.kg_disponibles - 0.5 && (
                              <small style={{ display: 'block', fontSize: '.66rem', color: 'var(--tinta-3)' }}>
                                {cifra(l.kg_otro)} apartados + {cifra(l.kg_disponibles - l.kg_otro)} libres
                              </small>
                            )}
                          </td>
                          <td className="num mono">{cifra(l.bultos_disponibles)}</td>
                          <td>
                            {cargable(l) ? (
                              <button type="button" className="btn btn-sutil btn-chico" onClick={() => elegir(l)}>
                                {elegido && claveDe(elegido) === k ? 'Elegido' : 'Elegir'}
                              </button>
                            ) : <span className="cargar-otra">Trasládelo primero</span>}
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
            <div className="cargar-confirma">
              <label className="form-campo" style={{ maxWidth: '14rem' }}>
                <span>Bultos de <b className="mono">{elegido.codigo_pallet}</b></span>
                <input className="campo mono" type="number" min={1} max={elegido.bultos_disponibles}
                       value={bultos} onChange={(e) => setBultos(Number(e.target.value))} />
                <small>
                  Hasta {cifra(elegido.bultos_disponibles)} · son{' '}
                  {cifra(bultos * elegido.kg_por_bulto, 1)} kg · sale de {donde(elegido)}
                </small>
              </label>
              {elegido.apartado_otro && (
                <small className="form-campo" style={{ maxWidth: '26rem', color: 'var(--atencion)' }} data-bloque="apartado-otro">
                  <span>
                    Está apartado para <b>{elegido.apartado_otro}</b>. Al cargarlo, ese apartado pasa a este
                    embarque; si después lo quita del contenedor, vuelve a {elegido.apartado_otro}.
                  </span>
                </small>
              )}
              {elegido.partes && (
                <small className="form-campo" style={{ maxWidth: '26rem' }} data-bloque="pallet-en-partes">
                  Pallet armado en {elegido.partes.length} fechas
                  ({elegido.partes.map((p) => `${cifra(p.bultos_disponibles)} b del ${fechaCorta(p.fecha_produccion)}`).join(' + ')}):
                  entra al contenedor con todas sus partes.
                  {parcial && ' Si sale solo una parte, se toma primero de la fecha más antigua.'}
                </small>
              )}
              {pideDivision && (
                <div className="form-campo" data-bloque="dividir-al-cargar" style={{ maxWidth: '26rem' }}>
                  <label style={{ display: 'inline-flex', gap: '.4rem', alignItems: 'center' }}>
                    <input type="checkbox" name="dividir" checked={dividir} onChange={(e) => setDividir(e.target.checked)} />
                    <span>
                      {elegido.partes
                        ? <>Dividir la fecha que queda a medias: lo que se carga de ella sale con un <b>N° de pallet nuevo</b></>
                        : <>Dividir el pallet: estos {cifra(bultos)} bultos salen con un <b>N° de pallet nuevo</b></>}
                    </span>
                  </label>
                  {dividir ? (
                    <>
                      <input className="campo mono" name="codigo_nuevo" value={codigoNuevo}
                             placeholder={`N° del pallet nuevo, p. ej. ${elegido.codigo_pallet}-A`}
                             onChange={(e) => setCodigoNuevo(e.target.value)} autoComplete="off" />
                      <small>
                        Al <b className="mono">{elegido.codigo_pallet}</b> le quedan{' '}
                        {cifra(elegido.bultos_disponibles - bultos)} bultos como saldo. Si estaban apartados
                        para un pedido, la reserva pasa con los sacos al pallet nuevo.
                      </small>
                    </>
                  ) : (
                    <small>Se cargan con el mismo número; lo que queda sigue en cámara como saldo del mismo pallet.</small>
                  )}
                </div>
              )}
              <div className="acciones-fila">
                <button type="button" className="btn btn-primario" onClick={agregar}
                        disabled={guardando || !(bultos > 0) || (pideDivision && dividir && codigoNuevo.trim().length < 3)}>
                  <Icono nombre="guardar" tamano={15} />
                  {guardando ? 'Agregando…' : pideDivision && dividir ? 'Dividir y agregar al contenedor' : 'Agregar al contenedor'}
                </button>
                <button type="button" className="btn btn-sutil" onClick={() => setElegido(null)}>
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
