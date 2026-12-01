'use client';

/**
 * ============================================================================
 *  CREAR UN CONTENEDOR PARA ESTE EMBARQUE
 * ============================================================================
 *  Un embarque puede llevar varios contenedores. Cada uno es un packing list
 *  con su matrícula, su precinto y su plano de estiba propio.
 *
 *  La capacidad viene puesta con la del contenedor estándar de la casa —22
 *  filas de 61 sacos, la del PLANO_POT_761— y se puede cambiar: no todos los
 *  contenedores son iguales.
 * ============================================================================
 */
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Icono } from '@/components/estructura/Icono';
import { accionSegura } from '@/lib/accionSegura';
import { crearPacking } from '../acciones';
import { avisoSaltoPacking, normalizarNumeroPacking, problemaNumeroPacking } from '@/lib/numeroPacking';
import type { PlantillaContenedor } from '@/lib/planoEstiba';

export function NuevoPacking({
  embarqueId,
  supervisores,
  puede,
  codigoPropuesto = null,
  plantillas = [],
}: {
  /** 40' y 20' de Configuración (103). La primera es la de siempre: 22 × 61, 27 TM. */
  plantillas?: PlantillaContenedor[];
  embarqueId: number;
  supervisores: { id: string; nombre: string }[];
  puede: boolean;
  /**
   * El N.º de packing que propone la base (084): el PL del embarque para su
   * primer contenedor; si no, el siguiente de la numeración. Editable.
   */
  codigoPropuesto?: string | null;
}) {
  const router = useRouter();
  const [guardando, iniciar] = useTransition();
  const [abierto, setAbierto] = useState(false);

  const [codigo, setCodigo] = useState(codigoPropuesto ?? '');
  const [contenedor, setContenedor] = useState('');
  const [precinto, setPrecinto] = useState('');
  const [filas, setFilas] = useState(plantillas[0]?.filas ?? 22);
  const [sacos, setSacos] = useState(plantillas[0]?.sacos_por_fila ?? 61);
  const [tope, setTope] = useState(plantillas[0]?.tope_kg ?? 27000);
  const plantilla = plantillas.find((p) => p.filas === filas && p.sacos_por_fila === sacos && p.tope_kg === tope)?.clave ?? '';
  const [supervisor, setSupervisor] = useState('');
  const [turno, setTurno] = useState<'dia' | 'noche'>('dia');
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'mal'; texto: string } | null>(null);

  const problemaCodigo = problemaNumeroPacking(codigo);

  function crear() {
    setAviso(null);
    iniciar(async () => {
      const r = await accionSegura(() => crearPacking({
        embarque_id: embarqueId,
        codigo: codigo || null,
        codigo_propuesto: codigoPropuesto,
        contenedor: contenedor || null,
        precinto: precinto || null,
        filas_contenedor: filas,
        sacos_por_fila: sacos,
        tope_kg: tope,
        supervisor_id: supervisor || null,
        turno,
        fecha_carga: null,
      }));
      if (!r.ok) { setAviso({ tipo: 'mal', texto: r.mensaje }); return; }
      router.push(`/logistica/packing/${r.id}`);
      router.refresh();
    });
  }

  if (!puede) return null;

  return (
    <>
      <button type="button" className="btn btn-primario" onClick={() => setAbierto(!abierto)}>
        <Icono nombre="packing" tamano={15} />
        {abierto ? 'Cancelar' : 'Nuevo contenedor'}
      </button>

      {aviso && (
        <div className={`ficha-aviso ${aviso.tipo === 'ok' ? 'ficha-aviso-info' : 'ficha-aviso-critico'} documento-mensaje`}
             role={aviso.tipo === 'ok' ? 'status' : 'alert'}>
          <Icono nombre="alerta" tamano={17} />
          <span>{aviso.texto}</span>
        </div>
      )}

      {abierto && (
        <div className="traslado-panel documento-mensaje">
          <strong>Nuevo contenedor</strong>
          <p>
            Se crea vacío. Después se le cargan los pallets y se arma su plano de estiba.
          </p>

          <div className="form-rejilla">
            <label className="form-campo">
              <span>N.º de packing <b className="req">*</b></span>
              <input className="campo mono" name="codigo_packing" value={codigo} maxLength={30}
                     data-error={problemaCodigo ? 'si' : undefined}
                     onChange={(e) => setCodigo(e.target.value.toUpperCase())}
                     onBlur={(e) => setCodigo(normalizarNumeroPacking(e.target.value))}
                     placeholder="PL POT1124" />
              <small data-aviso-codigo>
                {problemaCodigo
                  ?? avisoSaltoPacking(codigo, codigoPropuesto)
                  ?? (normalizarNumeroPacking(codigo) === normalizarNumeroPacking(codigoPropuesto)
                    ? 'Propuesto por el sistema; escriba el real si es otro.'
                    : 'Escrito a mano.')}
              </small>
            </label>
            <label className="form-campo">
              <span>N.º de contenedor</span>
              <input className="campo mono" value={contenedor} maxLength={20}
                     onChange={(e) => setContenedor(e.target.value.toUpperCase())}
                     placeholder="MSDU0000000" autoFocus />
            </label>
            <label className="form-campo">
              <span>Precinto</span>
              <input className="campo mono" value={precinto} maxLength={20}
                     onChange={(e) => setPrecinto(e.target.value.toUpperCase())}
                     placeholder="PRE000000" />
            </label>
            {plantillas.length > 0 && (
              <label className="form-campo">
                <span>Tipo de contenedor</span>
                <select className="campo" name="plantilla" value={plantilla}
                        onChange={(e) => {
                          const p = plantillas.find((x) => x.clave === e.target.value);
                          if (p) { setFilas(p.filas); setSacos(p.sacos_por_fila); setTope(p.tope_kg); }
                        }}>
                  <option value="">A medida</option>
                  {plantillas.map((p) => (
                    <option key={p.clave} value={p.clave}>{p.nombre} · {p.filas} × {p.sacos_por_fila} · {(p.tope_kg / 1000).toLocaleString('es-PE')} TM</option>
                  ))}
                </select>
              </label>
            )}
            <label className="form-campo">
              <span>Filas del contenedor</span>
              <input className="campo mono" type="number" min={1} max={60} value={filas}
                     onChange={(e) => setFilas(Number(e.target.value))} />
              <small>El estándar de la casa son 22.</small>
            </label>
            <label className="form-campo">
              <span>Sacos por fila</span>
              <input className="campo mono" type="number" min={1} max={200} value={sacos}
                     onChange={(e) => setSacos(Number(e.target.value))} />
              <small>El estándar son 61. Caben {(filas * sacos).toLocaleString('es-PE')} sacos.</small>
            </label>
            <label className="form-campo">
              <span>Tope de peso (kg)</span>
              <input className="campo mono" type="number" min={1} step={100} name="tope_kg" value={tope}
                     onChange={(e) => setTope(Number(e.target.value))} />
              <small>Lo que manda es el peso: con sacos chicos entran más por fila.</small>
            </label>
            <label className="form-campo">
              <span>Supervisor de carga</span>
              <select className="campo" value={supervisor} onChange={(e) => setSupervisor(e.target.value)}>
                <option value="">Sin asignar</option>
                {supervisores.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </label>
            <label className="form-campo">
              <span>Turno</span>
              <select className="campo" value={turno} onChange={(e) => setTurno(e.target.value as 'dia' | 'noche')}>
                <option value="dia">Día</option>
                <option value="noche">Noche</option>
              </select>
            </label>
          </div>

          <div className="acciones-fila">
            <button type="button" className="btn btn-primario" onClick={crear} disabled={guardando || !!problemaCodigo}
                    title={problemaCodigo ?? undefined}>
              <Icono nombre="guardar" tamano={15} />
              {guardando ? 'Creando…' : 'Crear contenedor'}
            </button>
            <button type="button" className="btn btn-sutil" onClick={() => setAbierto(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </>
  );
}
