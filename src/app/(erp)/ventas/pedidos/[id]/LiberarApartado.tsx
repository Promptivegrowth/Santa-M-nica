'use client';

/**
 * ============================================================================
 *  DESCOMPROMETER LA PROFORMA (Dany, 01/12)
 * ============================================================================
 *  «Proforma comprometida que permita descomprometer». Suelta de una vez lo
 *  apartado para el pedido, sin cancelarlo: el pedido sigue vivo y se puede
 *  volver a apartar (por ejemplo desde otro almacén). Pide el motivo, como al
 *  liberar una reserva suelta; queda en el historial de cada lote.
 * ============================================================================
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Icono } from '@/components/estructura/Icono';
import { accionSegura } from '@/lib/accionSegura';
import { liberarApartadoDelPedido } from '@/app/(erp)/almacenes/reservas/acciones';

const SUGERENCIAS = [
  'Se despacha desde otro almacén',
  'El cliente postergó el embarque',
  'Se reasigna el stock a otro pedido',
  'Se apartó por error',
];

export function LiberarApartado({
  pedidoId,
  activas,
  tm,
  bloqueo,
}: {
  pedidoId: number;
  /** Reservas activas que esta persona puede soltar. */
  activas: number;
  tm: string;
  /** null si puede; si no, el porqué (se ve el botón apagado). */
  bloqueo: string | null;
}) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [pendiente, iniciar] = useTransition();

  function confirmar() {
    setAviso(null);
    iniciar(async () => {
      const r = await accionSegura(() => liberarApartadoDelPedido(pedidoId, motivo));
      setAviso({ ok: r.ok, texto: r.mensaje });
      if (r.ok) { setAbierto(false); setMotivo(''); router.refresh(); }
    });
  }

  return (
    <div data-bloque="liberar-apartado" style={{ padding: '0 1rem .8rem' }}>
      {!abierto ? (
        <button type="button" className="btn btn-secundario" data-accion="liberar-todo"
                disabled={!!bloqueo || activas === 0}
                title={bloqueo ?? (activas === 0 ? 'No hay stock apartado que se pueda liberar' : undefined)}
                onClick={() => { setAbierto(true); setAviso(null); }}>
          <Icono nombre="liberar" tamano={15} />
          Liberar todo lo apartado ({tm} TM)
        </button>
      ) : (
        <div className="liberar-caja">
          <p className="liberar-titulo">
            Liberar <strong>{activas} reserva{activas === 1 ? '' : 's'} · {tm} TM</strong> de este pedido. El pedido
            no se cancela: se puede volver a apartar. ¿Por qué?
          </p>
          <div className="liberar-sugerencias">
            {SUGERENCIAS.map((s) => (
              <button key={s} type="button" className="pill pill-neutro liberar-sugerencia" onClick={() => setMotivo(s)}>{s}</button>
            ))}
          </div>
          <textarea className="campo" rows={2} maxLength={300} value={motivo} name="motivo_liberar_todo"
                    onChange={(e) => setMotivo(e.target.value)}
                    placeholder="Escriba el motivo o elija uno de arriba…" aria-label="Motivo de la liberación" />
          <div className="liberar-botones">
            <button type="button" className="btn btn-primario" onClick={confirmar}
                    disabled={pendiente || motivo.trim().length < 5}>
              {pendiente ? 'Liberando…' : 'Liberar todo'}
            </button>
            <button type="button" className="btn btn-sutil" onClick={() => setAbierto(false)} disabled={pendiente}>Cancelar</button>
          </div>
          <p className="liberar-nota">Lo cargado en un contenedor no se toca: primero se quita del packing.</p>
        </div>
      )}
      {aviso && <p className={aviso.ok ? 'aviso-ok' : 'accion-error'} role="status" style={{ marginTop: '.4rem' }}>{aviso.texto}</p>}
    </div>
  );
}
