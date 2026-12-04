/**
 * PROGRAMAR UN EMBARQUE
 * Trae los catálogos y los pedidos que tienen stock apartado esperando salir.
 */
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { crearClienteServidor, obtenerUsuarioActual } from '@/lib/supabase/servidor';
import { CabeceraPagina, Panel } from '@/components/ui/Pagina';
import { FormularioEmbarque } from './FormularioEmbarque';
import { pedidosParaEmbarcar } from '../acciones';
import { armarSalidas } from '@/lib/bodegasSalida';
import { puedeVender, type Rol } from '@/lib/navegacion';
import { PUEDEN_EMBARQUES, PUEDEN_CONSOLIDAR, mensajeNoPuede, rolPuede } from '@/lib/permisosLogistica';

export const metadata: Metadata = { title: 'Nuevo embarque' };
export const dynamic = 'force-dynamic';

const PUEDEN: string[] = PUEDEN_EMBARQUES;

export default async function PaginaNuevoEmbarque() {
  const usuario = await obtenerUsuarioActual();
  if (!PUEDEN.includes(usuario?.rol ?? '')) redirect('/logistica/embarques');

  const supabase = await crearClienteServidor();
  const [
    { data: almacenes }, { data: destinos }, { data: transportistas },
    { data: vehiculos }, { data: conductores }, { data: plPropuesto }, { data: operadores },
  ] = await Promise.all([
    supabase.from('almacenes').select('id, nombre, operador').eq('activo', true).order('orden').order('nombre'),
    supabase.from('destinos').select('id, puerto, pais').eq('activo', true).order('puerto'),
    supabase.from('transportistas').select('id, razon_social').eq('activo', true).order('razon_social'),
    supabase.from('vehiculos').select('id, placa, soat_vence, revision_vence').eq('activo', true).order('placa'),
    supabase.from('conductores').select('id, nombre').eq('activo', true).order('nombre'),
    //  «Observaciones ERP 4», 11 y 13: el PL propuesto y los operadores ya usados.
    supabase.rpc('proponer_numero_packing'),
    supabase.from('embarques').select('operador_logistico').not('operador_logistico', 'is', null).limit(500),
  ]);

  /* Santa Mónica es un solo almacén de salida, no tres cámaras (Dany, 28/11). */
  const salidas = armarSalidas((almacenes ?? []).map((a) => ({ id: Number(a.id), nombre: String(a.nombre), operador: (a.operador as string) ?? null })));
  const primerAlmacen = Number(salidas.opciones[0]?.id ?? 0);
  const pedidos = await pedidosParaEmbarcar(primerAlmacen);
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });

  return (
    <>
      <CabeceraPagina
        titulo="Programar embarque"
        descripcion="La salida: qué día, desde qué bodega y hacia qué puerto. Después se le crea el contenedor y se le carga la mercadería."
        volver={{ href: '/logistica/embarques', texto: 'Volver a embarques' }}
      />
      <Panel>
        <FormularioEmbarque
          almacenes={salidas.opciones}
          destinos={(destinos ?? []).map((x) => ({
            id: x.id as number, puerto: x.puerto as string, pais: (x.pais as string) ?? '',
          }))}
          transportistas={(transportistas ?? []).map((t) => ({
            id: t.id as number, nombre: t.razon_social as string,
          }))}
          vehiculos={(vehiculos ?? []).map((v) => ({
            id: v.id as number,
            placa: v.placa as string,
            soat: (v.soat_vence as string) ?? null,
            revision: (v.revision_vence as string) ?? null,
          }))}
          conductores={(conductores ?? []).map((c) => ({ id: c.id as number, nombre: c.nombre as string }))}
          pedidos={pedidos}
          hoy={hoy}
          plPropuesto={(plPropuesto as string | null) ?? null}
          puedeAgregarDestino={puedeVender((usuario?.rol ?? 'consulta') as Rol)}
          sugerenciasOperador={[...new Set((operadores ?? []).map((o) => String(o.operador_logistico ?? '').trim()).filter(Boolean))].sort()}
          noPuedeTrasladar={rolPuede(usuario?.rol, PUEDEN_CONSOLIDAR)
            ? null
            : mensajeNoPuede(usuario?.rol, 'armar traslados de consolidación', PUEDEN_CONSOLIDAR) + ' Pídales que lo armen.'}
        />
      </Panel>
    </>
  );
}
