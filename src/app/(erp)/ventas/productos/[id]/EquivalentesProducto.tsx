'use client';

/**
 * ============================================================================
 *  EQUIVALENTES DE UN PRODUCTO (098, Isaac 30/11)
 * ============================================================================
 *  «Filete B» ↔ «Filete L-P»: el mismo producto con otro nombre. El cliente
 *  pide uno y en Almacén está el otro, y se despacha cualquiera. Lo que se
 *  declara aquí vale en los dos sentidos y aparece al comprometer, con
 *  «Incluir SKU equivalentes». El pedido sigue diciendo lo que pidió el
 *  cliente: la reserva anota qué se pidió y qué se apartó.
 * ============================================================================
 */
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icono } from '@/components/estructura/Icono';
import { accionSegura } from '@/lib/accionSegura';
import { fijarEquivalentes } from '../accionesMaestro';

export type ProductoEquivalente = { id: number; codigo: string; corte: string; href: string | null };

const plano = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function EquivalentesProducto({
  skuId, actuales, opciones, puede,
}: {
  skuId: number;
  actuales: ProductoEquivalente[];
  /** Los productos de la misma especie que se pueden declarar. */
  opciones: { id: number; codigo: string; corte: string }[];
  puede: boolean;
}) {
  const router = useRouter();
  const [editando, setEditando] = useState(false);
  const [marcados, setMarcados] = useState<number[]>(actuales.map((a) => a.id));
  const [busca, setBusca] = useState('');
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [guardando, iniciar] = useTransition();

  const filtradas = useMemo(() => {
    const t = plano(busca.trim());
    return opciones
      .filter((o) => !t || plano(`${o.codigo} ${o.corte}`).includes(t) || marcados.includes(o.id))
      .slice(0, 80);
  }, [busca, opciones, marcados]);

  function guardar() {
    setAviso(null);
    iniciar(async () => {
      const r = await accionSegura(() => fijarEquivalentes(skuId, marcados));
      setAviso({ ok: r.ok, texto: r.mensaje });
      if (r.ok) { setEditando(false); router.refresh(); }
    });
  }

  return (
    <div data-bloque="equivalentes">
      {actuales.length === 0 ? (
        <p style={{ margin: 0, color: 'var(--tinta-3)', fontSize: '.85rem' }}>
          Sin equivalentes declarados. Al comprometer solo se ofrecen otras presentaciones del mismo corte.
        </p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '.88rem' }}>
          {actuales.map((a) => (
            <li key={a.id}>
              {a.href ? <Link href={a.href}><span className="mono">{a.codigo}</span> {a.corte}</Link>
                : <><span className="mono">{a.codigo}</span> {a.corte}</>}
            </li>
          ))}
        </ul>
      )}
      <p style={{ margin: '.5rem 0 0', color: 'var(--tinta-3)', fontSize: '.74rem' }}>
        Al apartar stock, con «Incluir SKU equivalentes», también se ofrecen sus pallets. El pedido sigue
        diciendo lo que pidió el cliente; la reserva anota qué se apartó.
      </p>

      {puede && !editando && (
        <button type="button" className="btn btn-sutil btn-chico" style={{ marginTop: '.6rem' }}
                data-accion="editar-equivalentes"
                onClick={() => { setMarcados(actuales.map((a) => a.id)); setBusca(''); setAviso(null); setEditando(true); }}>
          <Icono nombre="editar" tamano={13} /> {actuales.length ? 'Cambiar equivalentes' : 'Agregar equivalentes'}
        </button>
      )}

      {editando && (
        <div style={{ marginTop: '.7rem', display: 'grid', gap: '.5rem' }}>
          <input className="campo" type="search" value={busca} autoFocus
                 placeholder="Buscar por código o corte: 183, L-P 2000…"
                 onChange={(e) => setBusca(e.target.value)} />
          <div style={{ maxHeight: '14rem', overflowY: 'auto', border: '1px solid var(--linea)', borderRadius: 'var(--radio)', padding: '.4rem .6rem' }}>
            {filtradas.length === 0 && <small style={{ color: 'var(--tinta-3)' }}>Ningún producto con ese texto.</small>}
            {filtradas.map((o) => (
              <label key={o.id} style={{ display: 'flex', gap: '.4rem', alignItems: 'center', fontSize: '.85rem', padding: '.15rem 0' }}>
                <input type="checkbox" checked={marcados.includes(o.id)} disabled={guardando}
                       onChange={(e) => setMarcados((m) => (e.target.checked ? [...m, o.id] : m.filter((x) => x !== o.id)))} />
                <span className="mono">{o.codigo}</span> {o.corte}
              </label>
            ))}
          </div>
          <div className="acciones-fila">
            <button type="button" className="btn btn-primario btn-chico" onClick={guardar} disabled={guardando}>
              {guardando ? 'Guardando…' : `Guardar (${marcados.length})`}
            </button>
            <button type="button" className="btn btn-sutil btn-chico" onClick={() => setEditando(false)} disabled={guardando}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      {aviso && (
        <small style={{ display: 'block', marginTop: '.4rem', color: aviso.ok ? 'var(--ok)' : 'var(--critico)' }}>{aviso.texto}</small>
      )}
    </div>
  );
}
