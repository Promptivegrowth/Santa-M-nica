/**
 * ============================================================================
 *  CATÁLOGOS PARA LOS FORMULARIOS DE VENTA
 * ============================================================================
 *  Tanto la cotización como el pedido directo necesitan exactamente los mismos
 *  datos de partida: clientes, vendedores, destinos, listas de precio, el
 *  catálogo de productos con su disponibilidad y los parámetros del negocio.
 *
 *  Se cargan una sola vez, aquí, y los dos formularios los reutilizan.
 *
 *  DECISIÓN DE RENDIMIENTO
 *  El catálogo de productos viaja entero al navegador (unas 360 unidades
 *  vendibles, alrededor de 40 kB) para que el buscador responda al instante.
 *  Si cada tecla disparara una consulta al servidor, escribir sería incómodo.
 *  El PRECIO, en cambio, sí se consulta al servidor cada vez: depende del
 *  cliente y del volumen, y esa lógica debe vivir en un solo sitio.
 * ============================================================================
 */
import { crearClienteServidor } from '@/lib/supabase/servidor';
import { traerTodo } from '@/lib/traerTodo';
import { cotizacionConSacos } from '@/lib/sacosAlternativosServidor';
import { diasDePlazos, type FormaPago } from '@/lib/condicionesVenta';

/** Una persona de contacto del cliente, para dirigirle la cotización. */
export type ContactoCliente = {
  id: number;
  cliente_id: number;
  nombre: string;
  cargo: string;
  telefono: string;
  email: string;
  principal: boolean;
};

/** Una cuenta de cobro de Santa Mónica, para imprimirla en el documento. */
export type CuentaCobro = {
  id: number;
  banco: string;
  tipo: 'corriente' | 'ahorros' | 'detraccion';
  moneda: 'USD' | 'PEN';
  numero: string;
  cci: string;
  swift: string;
  principal: boolean;
};

export type UnidadVendible = {
  id: number;
  sku: string;
  especie: string;
  formato: string;
  corte: string;
  presentacion: string;
  /** «placas», «IQF», «bloque»… Es como se pide el producto por teléfono. */
  congelamiento: string;
  disponible_kg: number;
  /** El producto (SKU) y los kilos por saco: para ofrecer sacos alternativos (Isaac, 30/11). */
  sku_id: number;
  peso_bulto_kg: number;
};

/** Desenvuelve las relaciones anidadas, que Supabase devuelve como listas. */
function primero<T>(v: unknown): T | undefined {
  return (Array.isArray(v) ? v[0] : v) as T | undefined;
}

export async function cargarCatalogoVenta() {
  const supabase = await crearClienteServidor();

  const [
    { data: clientes },
    { data: vendedores },
    { data: destinos },
    { data: listas },
    { data: unidades },
    { data: parametros },
    { data: disponibles },
    { data: contactos },
    { data: cuentas },
  ] = await Promise.all([
    supabase
      .from('clientes')
      .select('id, razon_social, pais, moneda, bloqueado, forma_pago, adelanto_pct, vendedor_id')
      .eq('activo', true)
      .order('razon_social'),
    supabase.from('vendedores').select('id, nombre').eq('activo', true).order('nombre'),
    //  Todos, con su estado: el campo ofrece los activos y conserva el ya elegido (106).
    supabase.from('destinos').select('id, puerto, pais, activo').order('puerto'),
    supabase
      .from('listas_precio')
      .select('id, nombre, moneda, incoterm')
      .eq('activo', true)
      .order('vigente_desde', { ascending: false }),
    /* Todas, sin el tope de 600 de antes: ya había 599 activas y la siguiente
       habría desaparecido del buscador sin avisar (30/11). */
    traerTodo<Record<string, unknown>>((d, h) => supabase
      .from('sku_presentaciones')
      .select('id, sku_id, skus(codigo, corte, especies(nombre), formatos(nombre)), presentaciones(codigo, descripcion, congelamiento, peso_bulto_kg)')
      .eq('activo', true)
      .order('id')
      .range(d, h)).then((data) => ({ data })),
    supabase
      .from('parametros')
      .select('clave, valor')
      .in('clave', [
        'igv_porcentaje',
        'cotizacion_validez_dias',
        'tipo_cambio_referencial',
        'descuento_max_sin_autorizacion',
        //  Los plazos de cada prioridad (observaciones de octubre, punto 5).
        'plazo_dias_urgente', 'plazo_dias_alta', 'plazo_dias_normal', 'plazo_dias_baja',
      ]),
    // La disponibilidad en una sola consulta agregada, no 360 individuales
    supabase.from('v_disponibilidad').select('sku_presentacion_id, disponible_kg'),
    /*
     * Los contactos de TODOS los clientes viajan enteros al navegador, igual
     * que el catálogo de productos: son unos doscientos registros pequeños, y
     * así al cambiar de cliente su contacto aparece sin esperar a nada.
     */
    supabase
      .from('contactos')
      .select('id, cliente_id, nombre, cargo, telefono, email, principal')
      .eq('activo', true)
      .order('principal', { ascending: false })
      .order('nombre'),
    supabase
      .from('cuentas_bancarias')
      .select('id, banco, tipo, moneda, numero, cci, swift, principal')
      .eq('activo', true)
      .order('principal', { ascending: false })
      .order('banco'),
  ]);

  const stockPorUnidad = new Map<number, number>();
  for (const d of disponibles ?? []) {
    const id = Number(d.sku_presentacion_id);
    stockPorUnidad.set(id, (stockPorUnidad.get(id) ?? 0) + Number(d.disponible_kg ?? 0));
  }

  const catalogo: UnidadVendible[] = (unidades ?? []).map((u) => {
    const sku = primero<Record<string, unknown>>(u.skus);
    const esp = primero<Record<string, unknown>>(sku?.especies);
    const fmt = primero<Record<string, unknown>>(sku?.formatos);
    const pres = primero<Record<string, unknown>>(u.presentaciones);
    return {
      id: u.id as number,
      sku: String(sku?.codigo ?? ''),
      especie: String(esp?.nombre ?? ''),
      formato: String(fmt?.nombre ?? ''),
      corte: String(sku?.corte ?? ''),
      // El código de la presentación entra en el texto porque en el almacén
      // se refieren a ella así: «PLACAS20 KG#8», no «2 X 10 KG».
      presentacion: [pres?.descripcion, pres?.codigo].filter(Boolean).join(' · '),
      congelamiento: String(pres?.congelamiento ?? ''),
      disponible_kg: stockPorUnidad.get(u.id as number) ?? 0,
      sku_id: Number(u.sku_id),
      peso_bulto_kg: Number(pres?.peso_bulto_kg ?? 0),
    };
  });

  //  096 · ¿La cotización ya guarda sacos alternativos? (el pedido sí, desde la 093)
  const sacosEnCotizacion = await cotizacionConSacos(supabase);

  const valor = (clave: string, defecto: number) =>
    Number((parametros ?? []).find((p) => p.clave === clave)?.valor ?? defecto);

  return {
    sacosEnCotizacion,
    clientes: (clientes ?? []).map((c) => ({
      id: c.id as number,
      nombre: c.razon_social as string,
      pais: (c.pais as string) ?? '—',
      moneda: (c.moneda as string) ?? 'USD',
      bloqueado: Boolean(c.bloqueado),
      //  Forma de pago habitual (lista de Comex, 065): la cotización la propone.
      forma_pago: (c.forma_pago as FormaPago | null) ?? null,
      adelanto_pct: c.adelanto_pct === null || c.adelanto_pct === undefined ? null : Number(c.adelanto_pct),
      //  085 · Su vendedor asignado: la cotización y el pedido directo lo proponen.
      vendedor_id: c.vendedor_id === null || c.vendedor_id === undefined ? null : Number(c.vendedor_id),
    })),
    vendedores: (vendedores ?? []).map((v) => ({
      id: v.id as number,
      nombre: v.nombre as string,
    })),
    destinos: (destinos ?? []).map((d) => ({
      id: d.id as number,
      nombre: d.puerto as string,
      pais: d.pais as string,
      activo: Boolean(d.activo),
    })),
    listas: (listas ?? []).map((l) => ({
      id: l.id as number,
      nombre: l.nombre as string,
      moneda: l.moneda as string,
      incoterm: l.incoterm as string,
    })),
    unidades: catalogo,
    contactos: (contactos ?? []).map((c) => ({
      id: c.id as number,
      cliente_id: c.cliente_id as number,
      nombre: c.nombre as string,
      cargo: (c.cargo as string) ?? '',
      telefono: (c.telefono as string) ?? '',
      email: (c.email as string) ?? '',
      principal: Boolean(c.principal),
    })) satisfies ContactoCliente[],
    cuentas: (cuentas ?? []).map((c) => ({
      id: c.id as number,
      banco: c.banco as string,
      tipo: c.tipo as CuentaCobro['tipo'],
      moneda: c.moneda as 'USD' | 'PEN',
      numero: c.numero as string,
      cci: (c.cci as string) ?? '',
      swift: (c.swift as string) ?? '',
      principal: Boolean(c.principal),
    })) satisfies CuentaCobro[],
    igv: valor('igv_porcentaje', 18),
    validezDefecto: valor('cotizacion_validez_dias', 15),
    tipoCambioDefecto: valor('tipo_cambio_referencial', 3.75),
    topeDescuento: valor('descuento_max_sin_autorizacion', 3),
    plazos: diasDePlazos((parametros ?? []) as { clave: string; valor: unknown }[]),
  };
}
