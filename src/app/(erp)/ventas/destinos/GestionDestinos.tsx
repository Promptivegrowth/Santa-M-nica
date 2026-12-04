'use client';

/**
 * ============================================================================
 *  MAESTRO DE DESTINOS · Ventas › Destinos (Isaac 03/12, migración 106)
 * ============================================================================
 *  «Los Destinos, que permita agregar los nuevos con un botón +, que también
 *  permita eliminar, y también inactivar para que no aparezcan en las
 *  opciones.»
 *
 *  Igual que el maestro de vendedores: la fila dice cuántos documentos usan
 *  el destino, porque eso decide si se puede eliminar o solo inactivar, y el
 *  botón lo explica en vez de desaparecer. Uno inactivo deja de salir en las
 *  listas de cotización, pedido y embarque; los documentos que ya lo tienen
 *  lo conservan.
 * ============================================================================
 */
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Icono } from '@/components/estructura/Icono';
import { accionSegura } from '@/lib/accionSegura';
import { agregarDestino, guardarDestino, cambiarEstadoDestino, eliminarDestino } from '../accionesDestino';

export type FilaDestino = {
  id: number; puerto: string; pais: string; activo: boolean;
  cotizaciones: number; pedidos: number; embarques: number;
};

type Aviso = { ok: boolean; texto: string } | null;

function MensajeAviso({ aviso }: { aviso: Aviso }) {
  if (!aviso) return null;
  return (
    <div className={`ficha-aviso ${aviso.ok ? 'ficha-aviso-ok' : 'ficha-aviso-critico'} documento-mensaje`}
         role={aviso.ok ? 'status' : 'alert'} data-aviso="destinos">
      <Icono nombre={aviso.ok ? 'calidad' : 'alerta'} tamano={17} />
      <span>{aviso.texto}</span>
    </div>
  );
}

/** El mismo formulario para agregar y para editar. */
function FormularioDestino({
  inicial, paises, guardando, textoBoton, alGuardar, alCancelar,
}: {
  inicial: { puerto: string; pais: string }; paises: string[]; guardando: boolean; textoBoton: string;
  alGuardar: (puerto: string, pais: string) => void; alCancelar: () => void;
}) {
  const [puerto, setPuerto] = useState(inicial.puerto);
  const [pais, setPais] = useState(inicial.pais);
  const listo = puerto.trim().length >= 2 && pais.trim().length >= 2;
  return (
    <form data-bloque="formulario-destino" style={{ padding: '1rem', borderBottom: '1px solid var(--linea)' }}
          onSubmit={(e) => { e.preventDefault(); if (listo) alGuardar(puerto, pais); }}>
      <div className="form-rejilla" style={{ padding: 0 }}>
        <label className="form-campo">
          <span>Puerto o ciudad *</span>
          <input className="campo" name="puerto" value={puerto} maxLength={80} autoFocus
                 placeholder="Ej.: Qingdao" onChange={(e) => setPuerto(e.target.value)} />
        </label>
        <label className="form-campo">
          <span>País *</span>
          <input className="campo" name="pais" value={pais} maxLength={60} list="paises-maestro-destinos"
                 placeholder="Ej.: China" onChange={(e) => setPais(e.target.value)} />
          <datalist id="paises-maestro-destinos">
            {paises.map((p) => <option key={p} value={p} />)}
          </datalist>
          <small>Sale en la proforma y en el contrato.</small>
        </label>
      </div>
      <div style={{ display: 'flex', gap: '.6rem', marginTop: '.9rem' }}>
        <button type="submit" className="btn btn-primario" disabled={guardando || !listo} data-accion="guardar-destino">
          {guardando ? 'Guardando…' : textoBoton}
        </button>
        <button type="button" className="btn btn-sutil" disabled={guardando} onClick={alCancelar}>Cancelar</button>
      </div>
    </form>
  );
}

export function GestionDestinos({ filas, editable }: { filas: FilaDestino[]; editable: boolean }) {
  const router = useRouter();
  const [pendiente, iniciar] = useTransition();
  const [aviso, setAviso] = useState<Aviso>(null);
  const [nuevo, setNuevo] = useState(false);
  const [editando, setEditando] = useState<number | null>(null);
  const [eliminando, setEliminando] = useState<number | null>(null);
  const [buscar, setBuscar] = useState('');
  const [mostrar, setMostrar] = useState<'todos' | 'activos' | 'inactivos'>('todos');

  const paises = useMemo(() => [...new Set(filas.map((f) => f.pais).filter(Boolean))].sort(), [filas]);
  const activos = filas.filter((f) => f.activo).length;

  const visibles = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    return filas.filter((f) =>
      (mostrar === 'todos' || (mostrar === 'activos') === f.activo) &&
      (!q || `${f.puerto} ${f.pais}`.toLowerCase().includes(q)));
  }, [filas, buscar, mostrar]);

  function hacer(accion: () => Promise<{ ok: boolean; mensaje: string }>, alTerminar?: () => void) {
    setAviso(null);
    iniciar(async () => {
      const r = await accionSegura(accion);
      setAviso({ ok: r.ok, texto: r.mensaje });
      if (r.ok) { alTerminar?.(); router.refresh(); }
    });
  }

  const columnas = editable ? 7 : 6;

  return (
    <section className="panel" data-bloque="destinos">
      <div className="panel-cabecera">
        <span className="panel-titulo">Destinos · {filas.length} ({activos} activos)</span>
        {editable && !nuevo && (
          <button type="button" className="btn btn-primario btn-chico" data-accion="nuevo-destino"
                  onClick={() => { setNuevo(true); setEditando(null); setEliminando(null); setAviso(null); }}>
            <Icono nombre="mas" tamano={14} /> Nuevo destino
          </button>
        )}
      </div>

      <div style={{ padding: '.8rem 1rem 0', display: 'flex', gap: '.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <input className="campo" type="search" name="buscar" placeholder="Buscar puerto o país…" value={buscar}
               onChange={(e) => setBuscar(e.target.value)} style={{ flex: '1 1 14rem', maxWidth: '22rem' }} />
        <select className="campo" name="mostrar" value={mostrar} aria-label="Mostrar"
                onChange={(e) => setMostrar(e.target.value as typeof mostrar)} style={{ width: 'auto' }}>
          <option value="todos">Activos e inactivos</option>
          <option value="activos">Solo activos</option>
          <option value="inactivos">Solo inactivos</option>
        </select>
      </div>

      <div style={{ padding: '0 1rem' }}><MensajeAviso aviso={aviso} /></div>

      {nuevo && (
        <FormularioDestino
          inicial={{ puerto: '', pais: '' }} paises={paises}
          guardando={pendiente} textoBoton="Agregar destino"
          alCancelar={() => setNuevo(false)}
          alGuardar={(puerto, pais) => hacer(async () => {
            const r = await agregarDestino(puerto, pais);
            return { ok: r.ok, mensaje: r.mensaje };
          }, () => setNuevo(false))}
        />
      )}

      <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
        <table className="datos">
          <thead>
            <tr>
              <th>Puerto</th><th>País</th>
              <th className="num">Cotizaciones</th><th className="num">Pedidos</th><th className="num">Embarques</th>
              <th>Estado</th>{editable && <th>Acciones</th>}
            </tr>
          </thead>
          <tbody>
            {visibles.length === 0 && (
              <tr><td colSpan={columnas} style={{ textAlign: 'center', color: 'var(--tinta-3)', padding: '1.2rem' }}>
                Ningún destino coincide con la búsqueda.
              </td></tr>
            )}
            {visibles.map((d) => {
              const usos = d.cotizaciones + d.pedidos + d.embarques;
              if (editando === d.id) {
                return (
                  <tr key={d.id}>
                    <td colSpan={columnas} style={{ padding: 0 }}>
                      <FormularioDestino
                        inicial={{ puerto: d.puerto, pais: d.pais }} paises={paises}
                        guardando={pendiente} textoBoton="Guardar cambios"
                        alCancelar={() => setEditando(null)}
                        alGuardar={(puerto, pais) => hacer(() => guardarDestino(d.id, puerto, pais, d.activo), () => setEditando(null))}
                      />
                    </td>
                  </tr>
                );
              }
              return (
                <tr key={d.id} data-destino={d.id} data-activo={d.activo ? 'si' : 'no'}
                    style={d.activo ? undefined : { opacity: .65 }}>
                  <td><strong>{d.puerto}</strong></td>
                  <td>{d.pais}</td>
                  <td className="num">{d.cotizaciones}</td>
                  <td className="num">{d.pedidos}</td>
                  <td className="num">{d.embarques}</td>
                  <td>
                    <span className={`pill ${d.activo ? 'pill-ok' : ''}`}>{d.activo ? 'Activo' : 'Inactivo'}</span>
                  </td>
                  {editable && (
                    <td>
                      {eliminando === d.id ? (
                        <span style={{ display: 'inline-flex', gap: '.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '.8rem' }}>¿Eliminar «{d.puerto}»?</span>
                          <button type="button" className="btn btn-peligro btn-chico" disabled={pendiente} data-accion="confirmar-eliminar-destino"
                                  onClick={() => hacer(() => eliminarDestino(d.id), () => setEliminando(null))}>Sí, eliminar</button>
                          <button type="button" className="btn btn-sutil btn-chico" disabled={pendiente} onClick={() => setEliminando(null)}>No</button>
                        </span>
                      ) : (
                        <span style={{ display: 'inline-flex', gap: '.3rem', flexWrap: 'wrap' }}>
                          <button type="button" className="btn btn-sutil btn-chico" disabled={pendiente} data-accion="editar-destino"
                                  onClick={() => { setEditando(d.id); setNuevo(false); setEliminando(null); setAviso(null); }}>Editar</button>
                          <button type="button" className="btn btn-sutil btn-chico" disabled={pendiente}
                                  data-accion={d.activo ? 'inactivar-destino' : 'activar-destino'}
                                  title={d.activo ? 'Deja de aparecer en las opciones; los documentos que lo usan lo conservan' : 'Vuelve a aparecer en las opciones'}
                                  onClick={() => hacer(() => cambiarEstadoDestino(d.id, !d.activo))}>
                            {d.activo ? 'Inactivar' : 'Activar'}
                          </button>
                          <button type="button" className="btn btn-sutil btn-chico" data-accion="eliminar-destino"
                                  disabled={pendiente || usos > 0}
                                  title={usos > 0 ? 'Ya lo usan documentos: no se elimina, se inactiva' : `Eliminar ${d.puerto}`}
                                  onClick={() => { setEliminando(d.id); setAviso(null); }}>
                            <Icono nombre="papelera" tamano={13} /> Eliminar
                          </button>
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="pie-explicativo" style={{ padding: '.8rem 1rem', margin: 0 }}>
        <strong>Inactivar</strong> lo saca de las listas de cotización, pedido y embarque sin tocar los documentos
        que ya lo tienen. <strong>Eliminar</strong> solo se puede si ningún documento lo usa; si no, se inactiva.
      </p>
    </section>
  );
}
