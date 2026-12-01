'use client';

/**
 * ============================================================================
 *  PASAR EL SALDO A OTRO PALLET · ficha del pallet (102 · Dany, 01/12)
 * ============================================================================
 *  «Saldos que quedan de stock de pallets que han sido tomados para embarque,
 *  poderlos agregar a otro pallet nuevo ingresante.» Del pallet salió parte a
 *  un contenedor y en cámara quedaron unos sacos; Dany los pone encima de un
 *  pallet que acaba de entrar. Aquí se elige ese pallet y cuántos sacos pasan
 *  (por defecto, todo el saldo). Pasan a ser una parte del otro pallet, con su
 *  mismo número y la fecha de producción del saldo.
 * ============================================================================
 */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icono } from '@/components/estructura/Icono';
import { accionSegura } from '@/lib/accionSegura';
import { pasarSaldo, palletsParaSaldo, type PalletDestino } from '@/app/(erp)/almacenes/lotes/acciones';
import type { PosicionDivisible } from './DividirPallet';

const kgTexto = (n: number) => n.toLocaleString('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fechaTexto = (f: string) => (f ? f.slice(8, 10) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4) : '');

export function PasarSaldo({ loteId, pallet, posiciones, puede }: {
  loteId: number; pallet: string; posiciones: PosicionDivisible[]; puede: boolean;
}) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [guardando, iniciar] = useTransition();
  const [buscando, iniciarBusqueda] = useTransition();
  const conStock = posiciones.filter((p) => p.bultos > 0);
  const [almacenId, setAlmacenId] = useState<number>(conStock[0]?.almacen_id ?? 0);
  const pos = conStock.find((p) => p.almacen_id === almacenId) ?? conStock[0];
  const [bultos, setBultos] = useState(String(pos?.bultos ?? ''));
  const [peso, setPeso] = useState(String(pos?.kg ?? ''));
  const [pesoTocado, setPesoTocado] = useState(false);
  const [texto, setTexto] = useState('');
  const [destinos, setDestinos] = useState<PalletDestino[] | null>(null);
  const [destino, setDestino] = useState<PalletDestino | null>(null);
  const [detalle, setDetalle] = useState('');
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'mal'; texto: string; parte?: number } | null>(null);

  if (!puede || !pos) return null;

  const kgPorBulto = pos.bultos > 0 ? pos.kg / pos.bultos : 0;
  const nBultos = Number(bultos);
  const nPeso = Number(peso.replace(',', '.'));
  const todo = nBultos === pos.bultos;

  function elegirBodega(id: number) {
    setAlmacenId(id);
    const p = conStock.find((x) => x.almacen_id === id);
    setBultos(String(p?.bultos ?? '')); setPeso(String(p?.kg ?? '')); setPesoTocado(false);
    setDestinos(null); setDestino(null);
  }

  function cambiarBultos(t: string) {
    setBultos(t);
    const n = Number(t);
    //  Todo el saldo lleva todos sus kilos; si no, los kilos siguen a los bultos mientras nadie los toque.
    if (n === pos.bultos) setPeso(String(pos.kg));
    else if (!pesoTocado) setPeso(n > 0 ? String(Math.round(n * kgPorBulto * 1000) / 1000) : '');
  }

  function buscar() {
    setAviso(null);
    iniciarBusqueda(async () => {
      const r = await accionSegura(() => palletsParaSaldo(loteId, pos.almacen_id, texto));
      if (!Array.isArray(r)) { setAviso({ tipo: 'mal', texto: r.mensaje }); return; }
      setDestinos(r);
      if (r.length === 1) setDestino(r[0]);
    });
  }

  function enviar(evento: React.FormEvent) {
    evento.preventDefault();
    if (!destino) return;
    setAviso(null);
    iniciar(async () => {
      const r = await accionSegura(() => pasarSaldo({
        lote_id: loteId, almacen_id: pos.almacen_id, bultos: nBultos, peso_kg: nPeso,
        lote_destino: destino.lote_id, detalle,
      }));
      if (r.ok) {
        setAviso({ tipo: 'ok', texto: r.mensaje, parte: r.lote_nuevo_id });
        setAbierto(false); setDestino(null); setDestinos(null); setTexto(''); setDetalle('');
        router.refresh();
      } else {
        setAviso({ tipo: 'mal', texto: r.mensaje });
      }
    });
  }

  const avisoCaja = aviso && (
    <div className={`ficha-aviso ${aviso.tipo === 'ok' ? 'ficha-aviso-info' : 'ficha-aviso-critico'}`}
         role={aviso.tipo === 'ok' ? 'status' : 'alert'} data-aviso="pasar-saldo">
      <Icono nombre="alerta" tamano={16} />
      <span>
        {aviso.texto}
        {aviso.parte ? <> <Link href={`/almacenes/lotes/${aviso.parte}`} className="enlace-ficha">Abrir la parte</Link></> : null}
      </span>
    </div>
  );

  if (!abierto) {
    return (
      <div style={{ padding: '0 1rem .7rem' }}>
        {avisoCaja}
        <button type="button" className="btn btn-secundario" data-accion="pasar-saldo" onClick={() => setAbierto(true)}>
          <Icono nombre="traslados" tamano={15} />
          Pasar saldo a otro pallet
        </button>
        <small style={{ marginLeft: '.6rem', color: 'var(--tinta-3)' }}>
          Los sacos que quedaron se suman a un pallet que entra (mismo producto), y se cargan con él.
        </small>
      </div>
    );
  }

  return (
    <form className="dictamen" onSubmit={enviar} data-bloque="pasar-saldo">
      <div className="dictamen-cab">
        <strong>Pasar el saldo de <span className="mono">{pallet}</span> a otro pallet</strong>
        <button type="button" className="btn btn-sutil btn-chico" onClick={() => setAbierto(false)}>Cerrar</button>
      </div>
      {aviso?.tipo === 'mal' && avisoCaja}

      <div className="form-rejilla">
        {conStock.length > 1 && (
          <label className="form-campo">
            <span>Bodega del saldo</span>
            <select className="campo" value={pos.almacen_id} onChange={(e) => elegirBodega(Number(e.target.value))}>
              {conStock.map((p) => <option key={p.almacen_id} value={p.almacen_id}>{p.almacen} · {p.bultos} bultos</option>)}
            </select>
          </label>
        )}
        <label className="form-campo">
          <span>Bultos que pasan <b className="req">*</b></span>
          <input className="campo mono" type="number" min={1} max={pos.bultos} step={1} name="bultos_saldo"
                 value={bultos} onChange={(e) => cambiarBultos(e.target.value)} required />
          <small>El saldo tiene {pos.bultos} bultos · {kgTexto(pos.kg)} kg en {pos.almacen}.</small>
        </label>
        <label className="form-campo">
          <span>Kilos que pasan <b className="req">*</b></span>
          <input className="campo mono" inputMode="decimal" name="peso_saldo" value={peso} disabled={todo}
                 onChange={(e) => { setPeso(e.target.value); setPesoTocado(true); }} required />
          <small>{todo ? 'Pasa todo el saldo: todos sus kilos.' : kgPorBulto > 0 ? `Propuesto con ${kgTexto(kgPorBulto)} kg por bulto.` : ''}</small>
        </label>
      </div>

      {destino ? (
        <div className="form-consecuencia export" data-pista="destino">
          <Icono nombre="alerta" tamano={16} />
          <span>
            <b>Pallet al que se suma:</b> <span className="mono">{destino.pallet}</span> · {destino.almacen} ·{' '}
            {destino.bultos} bultos · {kgTexto(destino.kg)} kg.{' '}
            {nBultos > 0 && <>Queda con {destino.bultos + nBultos} bultos · {kgTexto(destino.kg + (nPeso || 0))} kg. </>}
            Los sacos del saldo conservan su fecha de producción y su trazabilidad (son una parte del pallet, con su
            mismo número); en el Kardex queda la salida de {pallet} y la entrada al otro, con un documento PAS.{' '}
            <button type="button" className="btn btn-sutil btn-chico" onClick={() => setDestino(null)}>Cambiar</button>
          </span>
        </div>
      ) : (
        <>
          <div className="form-rejilla">
            <label className="form-campo form-campo-ancho">
              <span>Pallet al que se suma <b className="req">*</b></span>
              <input className="campo mono" value={texto} name="buscar_destino"
                     placeholder="N° del pallet que entra, p. ej. 33755 (vacío: los más nuevos)"
                     onChange={(e) => setTexto(e.target.value)}
                     onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); buscar(); } }} />
              <small>Solo pallets del mismo producto y presentación, con stock en la misma bodega (en la planta, cualquier cámara).</small>
            </label>
            <div className="form-campo" style={{ alignSelf: 'end' }}>
              <button type="button" className="btn btn-secundario" onClick={buscar} disabled={buscando}>
                <Icono nombre="buscar" tamano={14} />
                {buscando ? 'Buscando…' : 'Buscar pallet'}
              </button>
            </div>
          </div>
          {destinos && (destinos.length === 0 ? (
            <p className="form-pista">No hay pallets de este producto con ese número en esa bodega.</p>
          ) : (
            <div className="tabla-envoltorio" style={{ marginTop: '.4rem' }}>
              <table className="datos">
                <thead>
                  <tr><th>Pallet</th><th>Bodega</th><th className="num">Producido</th><th className="num">Bultos</th><th className="num">Kilos</th><th></th></tr>
                </thead>
                <tbody>
                  {destinos.map((d) => (
                    <tr key={`${d.lote_id}-${d.almacen}`}>
                      <td className="mono">{d.pallet}</td>
                      <td style={{ fontSize: '.78rem' }}>{d.almacen}</td>
                      <td className="num">{fechaTexto(d.fecha)}</td>
                      <td className="num">{d.bultos}</td>
                      <td className="num">{kgTexto(d.kg)}</td>
                      <td><button type="button" className="btn btn-sutil" onClick={() => setDestino(d)}>Elegir</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </>
      )}

      <div className="form-rejilla">
        <label className="form-campo form-campo-ancho">
          <span>Detalle</span>
          <input className="campo" name="detalle_saldo" value={detalle} onChange={(e) => setDetalle(e.target.value)}
                 placeholder="p. ej. saldo del embarque PL POT1118, puesto sobre el pallet que entró hoy" maxLength={200} />
        </label>
      </div>

      <div className="form-acciones">
        <button type="submit" className="btn btn-primario"
                disabled={guardando || !destino || !(nBultos > 0) || nBultos > pos.bultos || !(nPeso > 0)}
                data-accion="confirmar-pasar-saldo">
          <Icono nombre="guardar" tamano={15} />
          {guardando ? 'Pasando…' : 'Pasar saldo'}
        </button>
      </div>
    </form>
  );
}
