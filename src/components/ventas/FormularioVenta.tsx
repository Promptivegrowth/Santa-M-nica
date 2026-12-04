'use client';

/**
 * ============================================================================
 *  FORMULARIO DE VENTA · sirve para cotización y para pedido directo
 * ============================================================================
 *  Es el mismo formulario en los dos casos —cliente, productos, precio,
 *  descuento, totales— así que se define UNA vez y se le dice en qué modo
 *  trabaja. Lo único que cambia son tres campos:
 *
 *    COTIZACIÓN          PEDIDO DIRECTO
 *    validez en días     orden de compra del cliente
 *                        prioridad
 *                        fechas de solicitud y compromiso
 *
 *  ¿Por qué existen los dos caminos?
 *  Porque en Santa Mónica unos clientes negocian el precio antes de pedir y
 *  otros piden directo. Obligar a inventarse una cotización para el segundo
 *  caso ensuciaría el indicador de conversión, que es justo lo que se quiere
 *  medir.
 *
 *  Tres cosas que se cuidaron en la experiencia:
 *   1. QUE NO HAYA QUE ADIVINAR NADA. Al elegir un producto, el sistema
 *      consulta solo el precio que le toca a ese cliente por ese volumen y
 *      muestra cuánto hay disponible.
 *   2. QUE AVISE ANTES DE EQUIVOCARSE. Si la cantidad supera lo disponible,
 *      la línea se marca en ámbar al instante.
 *   3. QUE LOS TOTALES SE VEAN SIEMPRE. La barra inferior queda fija.
 * ============================================================================
 */
import { useState, useTransition, useMemo, useEffect, useRef, useId } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  crearCotizacion,
  actualizarCotizacion,
  consultarPrecio,
  consultarTipoCambio,
} from '@/app/(erp)/ventas/cotizaciones/acciones';
import { crearPedidoDirecto } from '@/app/(erp)/ventas/pedidos/acciones';
import { detalleProductos, type DetalleProducto } from '@/app/(erp)/ventas/productos/acciones';
import { Icono } from '@/components/estructura/Icono';
import { num, dinero, tm } from '@/lib/formato';
import { revisarTipoCambio, TIPO_CAMBIO_MINIMO, TIPO_CAMBIO_MAXIMO } from '@/lib/moneda';
import { accionSegura } from '@/lib/accionSegura';
import { problemaNumeroProforma } from '@/lib/numeroProforma';
import { CampoNumeroProforma } from './CampoNumeroProforma';
//  085 · «Otro destino…»: destinos que no están en la lista (punto 12 de «Observaciones ERP 4»).
import { CampoDestino } from './CampoDestino';
import {
  CAMPOS_FILTRO, FILTROS_VACIOS, TITULO_FILTRO, buscarProductos, contarProductos, hayFiltros as hayFiltrosProducto,
  opcionesDeFiltro, palabrasDe, type CampoFiltro, type FiltrosProducto,
} from '@/lib/filtrosProducto';
import type { ContactoDocumento } from '@/lib/contactoDocumento';
import type { TipoCambioSunat } from '@/lib/tipoCambioSunat';
import {
  FORMAS_PAGO, PIDE_ADELANTO, PLAZO_DIAS_DEFECTO, calcularAdelanto, plazoReferencia,
  type FormaPago, type Prioridad,
} from '@/lib/condicionesVenta';

export type Modo = 'cotizacion' | 'pedido';

type Unidad = {
  id: number;
  sku: string;
  especie: string;
  formato: string;
  corte: string;
  presentacion: string;
  congelamiento: string;
  disponible_kg: number;
  sku_id: number;
  peso_bulto_kg: number;
};

type Opcion = { id: number; nombre: string; extra?: string };

/** Una persona del cliente. Todos sus campos menos el nombre son opcionales. */
type Contacto = {
  id: number;
  cliente_id: number;
  nombre: string;
  cargo: string;
  telefono: string;
  email: string;
  principal: boolean;
};

/** Una cuenta de cobro de la empresa. */
type Cuenta = {
  id: number;
  banco: string;
  tipo: 'corriente' | 'ahorros' | 'detraccion';
  moneda: 'USD' | 'PEN';
  numero: string;
  cci: string;
  swift: string;
  principal: boolean;
};

/** Una línea en pantalla: lo que se guarda más lo que ayuda a decidir. */
type LineaUI = {
  clave: string;
  sku_presentacion_id: number;
  cantidad_tm: number;
  precio_lista_tm: number;
  precio_tm: number;
  descuento_pct: number;
  disponible_kg: number;
  consultando: boolean;
  /** Al editar: hasta qué % ya estaba autorizado el descuento de esta línea. */
  descuento_autorizado_pct?: number | null;
  /** Otros pesos de saco que el cliente acepta (093/096, Isaac 30/11). */
  sacos_alternativos_kg?: number[];
};

/**
 * Datos de una cotización que ya existe, para volver a abrirla y corregirla.
 * Cuando llegan, el formulario deja de «crear» y pasa a «actualizar»: mismos
 * campos, mismas validaciones, distinto destino al guardar. Se reutiliza el
 * componente en lugar de escribir un segundo formulario casi idéntico, porque
 * dos formularios se desincronizan a la primera regla nueva.
 */
export type DatosEdicion = {
  id: number;
  numero: string;
  cliente_id: number;
  vendedor_id: number | null;
  destino_id: number | null;
  lista_id: number | null;
  moneda: 'USD' | 'PEN';
  tipo_cambio: number;
  incoterm: 'EXW' | 'FOB' | 'CFR' | 'CIF' | 'DAP';
  validez_dias: number;
  prioridad?: 'baja' | 'normal' | 'alta' | 'urgente';
  observaciones: string | null;
  /** Lo que tenía guardado; se respeta tal cual al reabrir el documento. */
  contacto?: ContactoDocumento;
  /* Observaciones de octubre: tipo de cambio, entrega y pago. */
  tipo_cambio_fecha?: string | null;
  tipo_cambio_fuente?: 'sunat' | 'manual' | null;
  tipo_cambio_clase?: 'compra' | 'venta' | null;
  fecha_tentativa_despacho?: string | null;
  forma_pago?: FormaPago | null;
  adelanto_pct?: number;
  adelanto_abonado?: number | null;
  adelanto_abonado_en?: string | null;
  /** 083 · Si la venta incluye certificado de captura. null = no se decidió (anterior a la 083). */
  certificado_captura?: boolean | null;
  cuentas?: number[];
  lineas: {
    sku_presentacion_id: number;
    cantidad_tm: number;
    precio_lista_tm: number;
    precio_tm: number;
    descuento_pct: number;
    /**
     * Hasta qué % alguien de Gerencia u Operaciones ya autorizó el descuento.
     * El servidor respeta esa autorización si no se sube el descuento, así
     * que la marca «Requiere autorización» no debe asustar en esa línea.
     */
    descuento_autorizado_pct?: number | null;
    sacos_alternativos_kg?: number[];
  }[];
};

/**
 * Marca dentro del texto la parte que el usuario escribió.
 *
 * Sin esto, ante doce resultados parecidos hay que leerlos enteros para saber
 * por qué salió cada uno. Con la coincidencia en negrita se ve de un vistazo.
 */
function resaltar(texto: string, busca: string): React.ReactNode {
  //  Palabra por palabra, como busca el buscador (Isaac 03/12).
  const palabras = palabrasDe(busca).filter((p) => p.length >= 2);
  if (!palabras.length) return texto;
  const escapar = (p: string) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const partes = texto.split(new RegExp(`(${palabras.map(escapar).join('|')})`, 'gi'));
  if (partes.length === 1) return texto;
  return partes.map((p, i) => (i % 2 === 1 ? <mark key={i} className="form-res-marca">{p}</mark> : p));
}

const nuevaClave = () => Math.random().toString(36).slice(2, 9);

/**
 * SACOS ALTERNATIVOS DE UNA LÍNEA (Isaac, 30/11)
 * Las mismas opciones que en el pedido (093): las otras presentaciones activas
 * del mismo producto, por su peso de saco, sean placas o túnel (si no es el
 * congelamiento de la línea, la opción lo dice). La proforma y la cotización
 * imprimen «*BAGS OF 16 KG/20 KG», y Almacén puede despachar con cualquiera.
 * Si el producto no tiene otra presentación, se dice: no desaparece sin más.
 */
function SacosDeLinea({ unidad, unidades, marcados, onCambio }: {
  unidad: Unidad;
  unidades: Unidad[];
  marcados: number[];
  onCambio: (kg: number[]) => void;
}) {
  const opciones = new Map<number, string[]>();
  for (const x of unidades) {
    if (x.sku_id !== unidad.sku_id || x.id === unidad.id) continue;
    if (!(x.peso_bulto_kg > 0) || x.peso_bulto_kg === unidad.peso_bulto_kg) continue;
    const texto = x.congelamiento && x.congelamiento !== unidad.congelamiento
      ? `${x.presentacion.split(' · ')[0]} · ${x.congelamiento === 'tunel' ? 'túnel' : x.congelamiento}`
      : x.presentacion.split(' · ')[0];
    const lista = opciones.get(x.peso_bulto_kg) ?? [];
    if (!lista.includes(texto)) opciones.set(x.peso_bulto_kg, [...lista, texto]);
  }
  //  Lo ya guardado se ve aunque esa presentación se haya desactivado después.
  for (const k of marcados) if (!opciones.has(k)) opciones.set(k, []);
  if (opciones.size === 0) {
    return (
      <span className="form-sacos" data-bloque="sacos-alternativos" data-sin-opciones="si"
            style={{ display: 'block', marginTop: '.3rem', fontSize: '.72rem', color: 'var(--tinta-3)' }}>
        Sacos alternativos: este producto no tiene otra presentación activa.
      </span>
    );
  }
  const lista = [...opciones].sort(([a], [b]) => a - b);
  return (
    <span className="form-sacos" data-bloque="sacos-alternativos"
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '.25rem .6rem', marginTop: '.3rem', fontSize: '.74rem' }}>
      <span style={{ color: 'var(--tinta-3)' }}>
        Saco de {num(unidad.peso_bulto_kg, unidad.peso_bulto_kg % 1 ? 1 : 0)} kg · también acepta:
      </span>
      {lista.map(([kg, descs]) => (
        <label key={kg} style={{ display: 'inline-flex', alignItems: 'center', gap: '.2rem', whiteSpace: 'nowrap' }}
               title="Otra presentación del mismo producto con la que se puede despachar">
          <input type="checkbox" checked={marcados.includes(kg)}
                 onChange={(e) => onCambio(e.target.checked ? [...marcados, kg].sort((a, b) => b - a) : marcados.filter((k) => k !== kg))} />
          <span className="mono">{num(kg, kg % 1 ? 1 : 0)} KG</span>
          {descs.length > 0 && <span style={{ color: 'var(--tinta-3)' }}>({descs.join(' / ')})</span>}
        </label>
      ))}
    </span>
  );
}
/*
 * «Hoy» es el de LIMA, no el de UTC. Con toISOString(), de siete de la noche
 * en adelante el formulario ya vivía en el día siguiente: la fecha de
 * solicitud salía con mañana y el plazo de un urgente se corría un día. Lo
 * destapó la prueba del plazo por prioridad (observaciones de octubre).
 */
const hoyISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const enDiasISO = (dias: number) => {
  const d = new Date(`${hoyISO()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

export function FormularioVenta({
  modo,
  clientes,
  vendedores,
  destinos,
  listas,
  unidades,
  contactos,
  cuentas,
  igv,
  validezDefecto,
  tipoCambioDefecto,
  topeDescuento,
  puedeAutorizarDescuento,
  edicion,
  plazos = PLAZO_DIAS_DEFECTO,
  clienteInicial,
  numeroPropuesto = null,
  sacosAlternativos = false,
}: {
  modo: Modo;
  /**
   * Isaac (30/11) · Si cada línea puede decir qué otros sacos acepta el
   * cliente («BAGS OF 20 KG/28 KG»). El pedido lo guarda desde la 093; la
   * cotización, desde la 096. Sin la columna en la base, no se ofrece.
   */
  sacosAlternativos?: boolean;
  clientes: (Opcion & { pais: string; moneda: string; bloqueado: boolean; forma_pago?: FormaPago | null; adelanto_pct?: number | null; vendedor_id?: number | null })[];
  vendedores: Opcion[];
  destinos: (Opcion & { pais: string; activo?: boolean })[];
  listas: (Opcion & { moneda: string; incoterm: string })[];
  unidades: Unidad[];
  contactos: Contacto[];
  cuentas: Cuenta[];
  igv: number;
  validezDefecto: number;
  tipoCambioDefecto: number;
  topeDescuento: number;
  puedeAutorizarDescuento: boolean;
  /** Presente solo cuando se está corrigiendo una cotización existente. */
  edicion?: DatosEdicion;
  /** Días de plazo de cada prioridad, de Configuración (punto 5). */
  plazos?: Record<Prioridad, number>;
  /** Cliente ya elegido al llegar desde su ficha («Cotizar» / «Nuevo pedido» con ?cliente=). */
  clienteInicial?: number;
  /** Pedido directo (082): el próximo número de proforma, que se puede cambiar. */
  numeroPropuesto?: string | null;
}) {
  const router = useRouter();
  const [guardando, iniciar] = useTransition();
  const esPedido = modo === 'pedido';
  const esEdicion = !!edicion;

  /* ----------------------------------------------------------------------
     Cabecera común.
     Cada campo arranca con el valor guardado si estamos editando, y con el
     valor por defecto si estamos creando. Es el único sitio donde el modo
     edición cambia algo: de ahí en adelante el formulario se comporta igual.
     ---------------------------------------------------------------------- */
  /*
   * Lo que se propone al elegir un cliente: su contacto principal y las
   * cuentas que se imprimen (la principal en la moneda del documento, y la de
   * detracción solo si el cliente es peruano —a un importador de China la
   * detracción no le dice nada—). Sirve para el desplegable y para el
   * cliente que llega elegido desde su ficha.
   */
  const contactoPrincipalDe = (id: number): ContactoDocumento => {
    const principal = contactos.find((c) => c.cliente_id === id && c.principal);
    return principal
      ? { id: principal.id, nombre: principal.nombre, cargo: principal.cargo, telefono: principal.telefono, email: principal.email }
      : { id: null, nombre: '', cargo: '', telefono: '', email: '' };
  };
  const cuentasPropuestasPara = (id: number, mon: string): number[] => {
    const esPeruano = clientes.find((c) => c.id === id)?.pais === 'Perú';
    return cuentas
      .filter((c) => (c.tipo === 'detraccion' ? esPeruano : c.principal && c.moneda === mon))
      .map((c) => c.id);
  };

  /*
   * Cliente que llega elegido desde su ficha («Cotizar» / «Nuevo pedido» con
   * ?cliente=). Antes ese parámetro se ignoraba. Solo al crear, y solo si se
   * le puede vender (un cliente bloqueado no se propone).
   */
  const deEntrada = !edicion && clienteInicial
    ? clientes.find((c) => c.id === clienteInicial && !c.bloqueado) ?? null
    : null;

  const [clienteId, setClienteId] = useState<number | ''>(edicion?.cliente_id ?? deEntrada?.id ?? '');
  /*
   * 085 · El vendedor: al crear se propone el asignado al cliente (punto 01 de
   * «Observaciones ERP 4»: la cotización de KULALIA quedó «Sin vendedor» y el
   * cliente tenía uno). Se puede cambiar; al reabrir se respeta el guardado.
   */
  const [vendedorId, setVendedorId] = useState<number | ''>(edicion?.vendedor_id ?? deEntrada?.vendedor_id ?? '');
  const [destinoId, setDestinoId] = useState<number | ''>(edicion?.destino_id ?? '');
  //  Los destinos agregados con «Otro destino…» se suman a la lista sin recargar (085).
  const [listaDestinos, setListaDestinos] = useState(destinos);
  const [listaId, setListaId] = useState<number | ''>(edicion?.lista_id ?? listas[0]?.id ?? '');
  const [moneda, setMoneda] = useState<'USD' | 'PEN'>(
    edicion?.moneda ?? (deEntrada?.moneda as 'USD' | 'PEN' | undefined) ?? 'USD'
  );
  const [tipoCambio, setTipoCambio] = useState(edicion?.tipo_cambio ?? tipoCambioDefecto);
  const [incoterm, setIncoterm] = useState<'EXW' | 'FOB' | 'CFR' | 'CIF' | 'DAP'>(
    //  081 · Por el país y no por la moneda: ahora todos los clientes están en dólares.
    edicion?.incoterm ?? (deEntrada?.pais === 'Perú' ? 'EXW' : 'FOB')
  );
  const [observaciones, setObservaciones] = useState(edicion?.observaciones ?? '');

  /* ----------------------------------------------------------------------
     CONTACTO Y CUENTAS · las dos secciones opcionales
     ----------------------------------------------------------------------
     Se pidió expresamente que no bloqueen: una oferta se guarda igual sin
     contacto y sin cuentas. Por eso no aparecen en ninguna validación.
     ---------------------------------------------------------------------- */
  const [contacto, setContacto] = useState<ContactoDocumento>(
    edicion?.contacto ?? (deEntrada ? contactoPrincipalDe(deEntrada.id) : { id: null, nombre: '', cargo: '', telefono: '', email: '' })
  );
  const [cuentasElegidas, setCuentasElegidas] = useState<number[]>(
    edicion?.cuentas ?? (deEntrada ? cuentasPropuestasPara(deEntrada.id, deEntrada.moneda) : [])
  );

  /* ---- Solo cotización ---- */
  const [validez, setValidez] = useState(edicion?.validez_dias ?? validezDefecto);

  /* ----------------------------------------------------------------------
     TIPO DE CAMBIO SUNAT (observaciones de octubre, punto 3)
     ----------------------------------------------------------------------
     Al abrir una cotización nueva se pide a SUNAT el del día y se pone solo.
     Si alguien lo cambia a mano, deja de ser «SUNAT» y pasa a «manual»: así
     el documento dice siempre la verdad sobre de dónde salió el número.
     ---------------------------------------------------------------------- */
  const [tcFuente, setTcFuente] = useState<'sunat' | 'manual'>(edicion?.tipo_cambio_fuente ?? 'manual');
  const [tcSunat, setTcSunat] = useState<Pick<TipoCambioSunat, 'compra' | 'venta' | 'publicado_el' | 'clase' | 'fecha'> | null>(
    edicion?.tipo_cambio_fuente === 'sunat' && edicion.tipo_cambio_fecha
      ? { compra: NaN, venta: NaN, publicado_el: edicion.tipo_cambio_fecha, clase: edicion.tipo_cambio_clase ?? 'venta', fecha: edicion.tipo_cambio_fecha }
      : null
  );
  const [tcConsulta, setTcConsulta] = useState<{ estado: 'consultando' | 'error'; texto?: string } | null>(null);

  async function traerTipoCambioSunat() {
    setTcConsulta({ estado: 'consultando' });
    const r = await consultarTipoCambio();
    if (!r.ok) { setTcConsulta({ estado: 'error', texto: r.mensaje }); return; }
    setTipoCambio(r.tc.valor);
    setTcSunat(r.tc);
    setTcFuente('sunat');
    setTcConsulta(null);
  }

  //  Solo al CREAR: una cotización que se reabre conserva el tipo con que se hizo.
  const pedidoSunat = useRef(false);
  useEffect(() => {
    if (esEdicion || pedidoSunat.current) return;
    pedidoSunat.current = true;
    void traerTipoCambioSunat();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---- Entrega y pago (puntos 4, 5 y 6) ---- */
  const [fechaTentativa, setFechaTentativa] = useState(edicion?.fecha_tentativa_despacho ?? '');
  const [formaPago, setFormaPago] = useState<FormaPago | ''>(edicion?.forma_pago ?? deEntrada?.forma_pago ?? '');
  /*
   * 083 · Certificado de captura (punto 05 de Oliver): opcional porque tiene
   * un costo adicional; se decide en cada cotización y llega a la proforma y
   * al contrato. Si se reabre una cotización de antes de la 083 (sin decidir)
   * y no se toca la casilla, no se envía: sigue la regla de antes.
   */
  const [certCaptura, setCertCaptura] = useState<boolean>(edicion?.certificado_captura ?? false);
  const [certTocado, setCertTocado] = useState(false);
  const [adelantoPct, setAdelantoPct] = useState(
    edicion?.adelanto_pct ?? (deEntrada?.forma_pago ? Number(deEntrada.adelanto_pct ?? 0) : 0)
  );
  const [abonado, setAbonado] = useState(
    edicion?.adelanto_abonado === null || edicion?.adelanto_abonado === undefined ? '' : String(edicion.adelanto_abonado)
  );

  /* ---- Solo pedido ---- */
  //  082 · El número de proforma viene propuesto y se puede cambiar por el real.
  const [numeroProforma, setNumeroProforma] = useState(numeroPropuesto ?? '');
  //  Lo que dijo el servidor del número (repetido…), junto al campo; se borra al escribir.
  const [errorNumero, setErrorNumero] = useState<string | null>(null);
  const [ocCliente, setOcCliente] = useState('');
  const [prioridad, setPrioridad] =
    useState<'baja' | 'normal' | 'alta' | 'urgente'>(edicion?.prioridad ?? 'normal');
  const [fechaSolicitada, setFechaSolicitada] = useState(hoyISO());
  const [fechaComprometida, setFechaComprometida] = useState(enDiasISO(21));

  /* ---- Líneas ---- */
  const [lineas, setLineas] = useState<LineaUI[]>(() =>
    (edicion?.lineas ?? []).map((l) => ({
      ...l,
      clave: nuevaClave(),
      // El disponible se recalcula al tocar la línea; al abrir se muestra el
      // del catálogo, que ya viene cargado en `unidades`.
      disponible_kg: unidades.find((u) => u.id === l.sku_presentacion_id)?.disponible_kg ?? 0,
      consultando: false,
    }))
  );
  const [busqueda, setBusqueda] = useState('');
  /* Filtros del buscador (Isaac 03/12): se quedan puestos al agregar, para
     sumar varios productos de la misma especie sin volver a elegirla. */
  const [filtros, setFiltros] = useState<FiltrosProducto>(FILTROS_VACIOS);
  const [soloStock, setSoloStock] = useState(false);
  const idFiltros = useId();
  const [mensaje, setMensaje] = useState<{ ok: boolean; texto: string } | null>(null);

  /* ----------------------------------------------------------------------
     AUTOCOMPLETADOR
     ----------------------------------------------------------------------
     `activo` es el resultado marcado con el teclado. Empieza en 0 para que
     pulsar Intro nada más escribir agregue el primero, que es lo que uno
     espera de un buscador.
     ---------------------------------------------------------------------- */
  const [activo, setActivo] = useState(0);
  const [abierto, setAbierto] = useState(false);
  const idResultados = useId();
  const cajaBusqueda = useRef<HTMLInputElement>(null);
  /*
   * Se cierra con un respiro para que el clic en un resultado llegue antes.
   * Con los filtros hay varias casillas: pasar de una a otra (o al buscador)
   * anula ese cierre pendiente, o la lista se cerraría bajo el cursor.
   */
  const cierrePendiente = useRef<ReturnType<typeof setTimeout> | null>(null);
  function abrirLista() {
    if (cierrePendiente.current) clearTimeout(cierrePendiente.current);
    setAbierto(true);
  }
  function cerrarLista() {
    cierrePendiente.current = setTimeout(() => setAbierto(false), 150);
  }

  /*
   * Detalle en vivo de lo que se está viendo. El catálogo local trae el stock
   * de cuando se abrió la pantalla; esto lo corrige con lo que hay AHORA, y
   * añade el precio que le toca a este cliente. Llega un instante después,
   * así que la lista no espera por él: se pinta y luego se refresca.
   */
  const [enVivo, setEnVivo] = useState<{ cliente: number; mapa: Map<number, DetalleProducto> }>({
    cliente: 0,
    mapa: new Map(),
  });
  const [consultandoVivo, setConsultandoVivo] = useState(false);

  /*
   * El dato en vivo se guarda junto al cliente para el que se pidió. Si se
   * cambia de cliente, el precio de antes deja de valer, así que se ignora en
   * lugar de borrarlo: no hace falta tocar el estado para eso, basta con no
   * leerlo. Un `setState` de limpieza dentro del efecto obligaría a React a
   * repintar dos veces por cada tecla.
   */
  const datoVivo = (id: number) =>
    enVivo.cliente === Number(clienteId) ? enVivo.mapa.get(id) : undefined;

  const cliente = clientes.find((c) => c.id === clienteId);

  /** Los contactos que tiene este cliente concreto. */
  const contactosDelCliente = useMemo(
    () => contactos.filter((c) => c.cliente_id === Number(clienteId)),
    [contactos, clienteId]
  );

  /**
   * Al cambiar de cliente se propone su contacto principal y las cuentas que
   * corresponden. Es una PROPUESTA: se puede cambiar o vaciar entera.
   *
   * Solo ocurre al crear. Editando una cotización se respeta lo que ya tenía,
   * porque cambiarlo por debajo sería alterar un documento que quizá ya se
   * envió.
   */
  function proponerParaCliente(id: number) {
    if (esEdicion) return;

    setContacto(contactoPrincipalDe(id));
    setCuentasElegidas(cuentasPropuestasPara(id, moneda));
  }

  /** Marca o desmarca una cuenta de la lista que irá impresa. */
  function alternarCuenta(id: number) {
    setCuentasElegidas((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
    );
  }

  /* ---- Buscador de productos: filtra en el navegador, sin esperas ---- */
  /*
   * Se busca sobre TODO lo que identifica al producto, porque cada área lo
   * nombra distinto: comercial dice «anillas», almacén dice «PLACAS20 KG»
   * y producción dice «IQF». Cualquiera de las tres tiene que encontrarlo.
   * Palabra por palabra y con los filtros de arriba (lib/filtrosProducto).
   */
  const conFiltros = hayFiltrosProducto(filtros, soloStock);
  const resultados = useMemo(
    () => buscarProductos(unidades, busqueda, filtros, soloStock, conFiltros ? 25 : 12),
    [busqueda, unidades, filtros, soloStock, conFiltros],
  );
  const totalResultados = useMemo(
    () => (conFiltros ? contarProductos(unidades, busqueda, filtros, soloStock) : resultados.length),
    [conFiltros, unidades, busqueda, filtros, soloStock, resultados.length],
  );
  /** Lo que ofrece cada casilla, según lo elegido en las demás. */
  const opcionesFiltro = useMemo(
    () => Object.fromEntries(CAMPOS_FILTRO.map((k) => [k, opcionesDeFiltro(unidades, filtros, k, soloStock)])) as Record<CampoFiltro, string[]>,
    [unidades, filtros, soloStock],
  );

  function filtrar(k: CampoFiltro, v: string) {
    setFiltros((f) => ({ ...f, [k]: v }));
    setActivo(0);
    abrirLista();
  }

  /*
   * Se consulta el detalle en vivo de los resultados visibles, con un retardo
   * de un cuarto de segundo: mientras alguien escribe «anillas» no tiene
   * sentido preguntar por «a», «an», «ani»… Solo por lo que quedó al parar.
   */
  //  El detalle en vivo, de los doce primeros: el servidor no resuelve más precios de una vez.
  const idsVisibles = resultados.slice(0, 12).map((r) => r.id).join(',');
  useEffect(() => {
    if (!clienteId || !idsVisibles) return;
    let vigente = true;

    const temporizador = setTimeout(async () => {
      if (!vigente) return;
      setConsultandoVivo(true);
      const ids = idsVisibles.split(',').map(Number);
      try {
        const detalle = await detalleProductos(ids, Number(clienteId));
        // Si el usuario siguió escribiendo, esta respuesta ya no vale.
        if (!vigente) return;
        setEnVivo({ cliente: Number(clienteId), mapa: new Map(detalle.map((d) => [d.id, d])) });
      } finally {
        if (vigente) setConsultandoVivo(false);
      }
    }, 250);

    return () => { vigente = false; clearTimeout(temporizador); };
  }, [idsVisibles, clienteId]);

  /*
   * TOTALES, recalculados con cada cambio.
   * El IGV solo grava la venta NACIONAL: la exportación no lo lleva. Es la
   * misma regla que aplica el PDF (cliente de fuera del Perú → sin IGV). Antes
   * el formulario lo sumaba siempre y el total en pantalla no coincidía con el
   * del documento; ahora, además, el adelanto se calcula sobre ese total.
   */
  const esNacional = cliente ? cliente.pais === 'Perú' : true;
  const igvAplicado = esNacional ? igv : 0;
  const totales = useMemo(() => {
    const subtotal = lineas.reduce(
      (s, l) => s + l.cantidad_tm * l.precio_tm * (1 - l.descuento_pct / 100),
      0
    );
    const toneladas = lineas.reduce((s, l) => s + l.cantidad_tm, 0);
    const impuesto = subtotal * (igvAplicado / 100);
    return { subtotal, impuesto, total: subtotal + impuesto, toneladas };
  }, [lineas, igvAplicado]);

  /* Punto 6: el adelanto sale del total; la diferencia, de lo abonado. */
  const adelanto = calcularAdelanto(totales.total, adelantoPct, abonado === '' ? null : Number(abonado));
  /* Punto 5: la fecha de referencia, la tentativa si la hay. */
  const plazo = plazoReferencia(prioridad, hoyISO(), fechaTentativa || null, plazos);

  /**
   * Al cambiar lo escrito, la marca vuelve al primer resultado. Si no se hace,
   * el teclado apunta a una fila que ya no es la misma y se agrega otra cosa.
   */
  function escribir(texto: string) {
    setBusqueda(texto);
    setActivo(0);
    setAbierto(true);
  }

  /** Flechas para moverse, Intro para agregar, Escape para cerrar. */
  function teclear(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!resultados.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActivo((i) => (i + 1) % resultados.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActivo((i) => (i - 1 + resultados.length) % resultados.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const elegido = resultados[activo];
      if (elegido) agregar(elegido);
    } else if (e.key === 'Escape') {
      setAbierto(false);
    }
  }

  /** Agrega un producto y consulta su precio para este cliente. */
  async function agregar(u: Unidad) {
    if (!clienteId) {
      setMensaje({ ok: false, texto: 'Elija primero el cliente: el precio depende de él.' });
      return;
    }
    if (lineas.some((l) => l.sku_presentacion_id === u.id)) {
      setMensaje({ ok: false, texto: 'Ese producto ya está en la lista. Modifique su cantidad.' });
      return;
    }

    const clave = nuevaClave();
    const cantidadInicial = 25;

    /*
     * Si el buscador ya trajo el precio y el stock en vivo de este producto,
     * se usan esos y no se vuelve a preguntar. No es solo por rapidez: si la
     * lista enseña un precio y la línea acaba con otro, el vendedor deja de
     * fiarse de lo que ve. Lo previsualizado y lo agregado tienen que coincidir.
     */
    const yaConocido = datoVivo(u.id);

    setLineas((ls) => [
      ...ls,
      {
        clave,
        sku_presentacion_id: u.id,
        cantidad_tm: cantidadInicial,
        precio_lista_tm: yaConocido?.precio_tm ?? 0,
        precio_tm: yaConocido?.precio_tm ?? 0,
        descuento_pct: 0,
        disponible_kg: yaConocido?.disponible_kg ?? u.disponible_kg,
        consultando: !yaConocido?.precio_tm,
      },
    ]);
    setBusqueda('');
    setMensaje(null);
    setAbierto(false);

    /*
     * Aun teniendo el precio previsualizado se vuelve a consultar, porque
     * aquel se resolvió para 1 TM y la línea arranca con 25: la escala por
     * volumen puede dar otro. La diferencia es que ahora la línea ya se ve
     * completa mientras tanto, en vez de con ceros.
     */
    const { precio, disponible_kg } = await consultarPrecio(u.id, Number(clienteId), cantidadInicial);
    setLineas((ls) =>
      ls.map((l) =>
        l.clave === clave
          ? { ...l, precio_lista_tm: precio, precio_tm: precio, disponible_kg, consultando: false }
          : l
      )
    );
  }

  function actualizar(clave: string, cambios: Partial<LineaUI>) {
    setLineas((ls) => ls.map((l) => (l.clave === clave ? { ...l, ...cambios } : l)));
  }

  function quitar(clave: string) {
    setLineas((ls) => ls.filter((l) => l.clave !== clave));
  }

  /** Al cambiar la cantidad puede cambiar el tramo de la escala de precio. */
  async function recalcularPrecio(clave: string, cantidad: number) {
    const linea = lineas.find((l) => l.clave === clave);
    if (!linea || !clienteId) return;
    actualizar(clave, { consultando: true });
    const { precio } = await consultarPrecio(linea.sku_presentacion_id, Number(clienteId), cantidad);
    setLineas((ls) =>
      ls.map((l) =>
        l.clave === clave
          ? {
              ...l,
              precio_lista_tm: precio,
              // Si el usuario no había tocado el precio a mano, se actualiza
              precio_tm: l.precio_tm === l.precio_lista_tm ? precio : l.precio_tm,
              consultando: false,
            }
          : l
      )
    );
  }

  function guardar() {
    setMensaje(null);

    if (!clienteId) {
      setMensaje({ ok: false, texto: 'Elija el cliente.' });
      return;
    }
    if (!lineas.length) {
      setMensaje({ ok: false, texto: 'Agregue al menos un producto.' });
      return;
    }
    const sinCantidad = lineas.findIndex((l) => !(l.cantidad_tm > 0));
    if (sinCantidad >= 0) {
      setMensaje({ ok: false, texto: `La cantidad de la línea ${sinCantidad + 1} debe ser mayor que cero.` });
      return;
    }
    if (esPedido && problemaNumeroProforma(numeroProforma)) {
      setMensaje({ ok: false, texto: problemaNumeroProforma(numeroProforma)! });
      return;
    }
    if (esPedido && fechaComprometida < fechaSolicitada) {
      setMensaje({ ok: false, texto: 'La fecha comprometida no puede ser anterior a la de solicitud.' });
      return;
    }
    if (!esPedido && formaPago === 'adelanto_saldo' && !(adelantoPct > 0)) {
      setMensaje({ ok: false, texto: 'Con «Adelanto y saldo» indique el % de adelanto.' });
      return;
    }

    /* Lo nuevo de octubre: viaja igual al crear que al modificar. */
    const condiciones = {
      tipo_cambio_fecha: tcFuente === 'sunat' ? (tcSunat?.publicado_el ?? null) : hoyISO(),
      tipo_cambio_fuente: tcFuente,
      tipo_cambio_clase: tcFuente === 'sunat' ? (tcSunat?.clase ?? 'venta') : null,
      fecha_tentativa_despacho: fechaTentativa || null,
      forma_pago: formaPago || null,
      adelanto_pct: adelantoPct,
      adelanto_abonado: abonado === '' ? null : Number(abonado),
      adelanto_abonado_en: abonado === '' ? null : (edicion?.adelanto_abonado_en ?? null),
      //  083 · Solo si se decidió (casilla tocada o ya decidida antes).
      ...(certTocado || !esEdicion || edicion?.certificado_captura != null ? { certificado_captura: certCaptura } : {}),
    };

    // Se descartan las tres ayudas de pantalla —la clave de React, el
    // disponible y el indicador de consulta en curso— porque son del
    // formulario, no del documento que se guarda.
    const lineasLimpias = lineas.map(({ clave: _c, disponible_kg: _d, consultando: _q, descuento_autorizado_pct: _a, sacos_alternativos_kg: sacos, ...l }) =>
      //  Sin la opción encendida no se mandan: el servidor conserva los que hubiera.
      (sacosAlternativos ? { ...l, sacos_alternativos_kg: sacos ?? [] } : l));

    iniciar(async () => {
      //  076: un corte de red vuelve como mensaje en el formulario, sin perder lo escrito.
      const r = await accionSegura(async () => esEdicion
        ? await actualizarCotizacion(edicion.id, {
            cliente_id: Number(clienteId),
            vendedor_id: vendedorId ? Number(vendedorId) : null,
            destino_id: destinoId ? Number(destinoId) : null,
            lista_id: listaId ? Number(listaId) : null,
            // La urgencia se pacta al cotizar y viaja al pedido al convertir.
            prioridad,
            moneda,
            tipo_cambio: tipoCambio,
            incoterm,
            validez_dias: validez,
            observaciones: observaciones.trim() || null,
            contacto,
            cuentas: cuentasElegidas,
            lineas: lineasLimpias,
            ...condiciones,
          })
        : esPedido
        ? await crearPedidoDirecto({
            cliente_id: Number(clienteId),
            vendedor_id: vendedorId ? Number(vendedorId) : null,
            destino_id: destinoId ? Number(destinoId) : null,
            moneda,
            tipo_cambio: tipoCambio,
            incoterm,
            oc_cliente: ocCliente.trim() || null,
            prioridad,
            fecha_solicitada: fechaSolicitada,
            fecha_comprometida: fechaComprometida,
            observaciones: observaciones.trim() || null,
            contacto,
            cuentas: cuentasElegidas,
            lineas: lineasLimpias,
            //  De dónde salió el tipo de cambio, igual que en la cotización.
            tipo_cambio_fecha: condiciones.tipo_cambio_fecha,
            tipo_cambio_fuente: condiciones.tipo_cambio_fuente,
            tipo_cambio_clase: condiciones.tipo_cambio_clase,
            numero_proforma: numeroProforma,
            numero_propuesto: numeroPropuesto,
            //  083 · El certificado de captura, decidido al registrar el pedido.
            certificado_captura: certCaptura,
          })
        : await crearCotizacion({
            cliente_id: Number(clienteId),
            vendedor_id: vendedorId ? Number(vendedorId) : null,
            destino_id: destinoId ? Number(destinoId) : null,
            lista_id: listaId ? Number(listaId) : null,
            // La urgencia se pacta al cotizar y viaja al pedido al convertir.
            prioridad,
            moneda,
            tipo_cambio: tipoCambio,
            incoterm,
            validez_dias: validez,
            observaciones: observaciones.trim() || null,
            contacto,
            cuentas: cuentasElegidas,
            lineas: lineasLimpias,
            ...condiciones,
          }));

      if (r.ok) {
        setMensaje({ ok: true, texto: r.mensaje });
        // Se deja casi un segundo para que el usuario lea la confirmación
        // antes de que la pantalla cambie debajo de sus manos.
        setTimeout(() => {
          if (esEdicion) router.push(`/ventas/cotizaciones/${edicion.id}`);
          else if (esPedido) router.push(`/ventas/pedidos/${r.id}`);
          else router.push(`/ventas/cotizaciones/${r.id}`);
        }, 900);
      } else {
        setMensaje({ ok: false, texto: r.mensaje });
        if ('campo' in r && r.campo === 'numero_proforma') setErrorNumero(r.mensaje);
      }
    });
  }

  const rutaVolver = esEdicion
    ? `/ventas/cotizaciones/${edicion.id}`
    : esPedido
    ? '/ventas/pedidos'
    : '/ventas/cotizaciones';
  const textoGuardar = esEdicion
    ? 'Guardar cambios'
    : esPedido
    ? 'Registrar pedido'
    : 'Guardar cotización';

  /*
   * Elegir el cliente propone su moneda, incoterm y forma de pago, y rehace
   * los precios. Es la misma función para el desplegable y para el cliente
   * que llega elegido desde su ficha (antes ese ?cliente= se ignoraba).
   */
  function elegirCliente(id: number | '') {
    if (id) proponerParaCliente(id);
    setClienteId(id);
    const c = clientes.find((x) => x.id === id);
    if (c) {
      setMoneda(c.moneda as 'USD' | 'PEN');
      setIncoterm(c.pais === 'Perú' ? 'EXW' : 'FOB');
      /*
       * La forma de pago habitual del cliente (lista de Comex): se
       * propone al crear, no al reabrir una cotización ya hecha.
       */
      //  085 · Su vendedor asignado, si no se eligió otro a mano.
      const anterior = clientes.find((x) => x.id === clienteId)?.vendedor_id ?? null;
      if (!esEdicion && c.vendedor_id && (vendedorId === '' || Number(vendedorId) === anterior)) {
        setVendedorId(c.vendedor_id);
      }
      if (!esEdicion && c.forma_pago) {
        setFormaPago(c.forma_pago);
        setAdelantoPct(Number(c.adelanto_pct ?? 0));
      }
    }
    // Los precios dependen del cliente: hay que rehacerlos
    if (lineas.length) {
      setLineas([]);
      setMensaje({
        ok: false,
        texto: 'Se limpiaron las líneas: los precios dependen del cliente.',
      });
    }
  }

  return (
    <div className="form-venta">
      {/* ══════ CABECERA ══════ */}
      <section className="panel mb-espacio">
        <div className="panel-cabecera">
          <span className="panel-titulo">
            {esPedido ? 'Datos del pedido' : 'Datos de la cotización'}
          </span>
        </div>
        <div className="form-rejilla">
          {/* 082 · Primero el número: es como Santa Mónica nombra la proforma. */}
          {esPedido && (
            <CampoNumeroProforma valor={numeroProforma} onChange={(v) => { setNumeroProforma(v); setErrorNumero(null); }}
                                 propuesto={numeroPropuesto} disabled={guardando} error={errorNumero} />
          )}

          <label className="form-campo form-ancho">
            <span className="etiqueta">Cliente *</span>
            <select
              className="campo"
              value={clienteId}
              onChange={(e) => elegirCliente(e.target.value ? Number(e.target.value) : '')}
            >
              <option value="">— Elija un cliente —</option>
              {clientes.map((c) => (
                <option key={c.id} value={c.id} disabled={c.bloqueado}>
                  {c.nombre} · {c.pais}{c.bloqueado ? ' (bloqueado)' : ''}
                </option>
              ))}
            </select>
            {cliente?.bloqueado && (
              <span className="form-aviso-campo">Este cliente tiene el crédito bloqueado.</span>
            )}
          </label>

          <label className="form-campo">
            <span className="etiqueta">Vendedor</span>
            <select
              className="campo"
              value={vendedorId}
              onChange={(e) => setVendedorId(e.target.value ? Number(e.target.value) : '')}
            >
              {/* Vacío = la cotización queda sin vendedor. Antes decía «Venta directa» y se confundía con el vendedor «Venta Directa Santa Mónica». */}
              <option value="">Sin vendedor</option>
              {vendedores.map((v) => <option key={v.id} value={v.id}>{v.nombre}</option>)}
            </select>
          </label>

          {/* 085 · Con «Otro destino…» para los que no están en la lista. */}
          <CampoDestino
            destinos={listaDestinos}
            valor={destinoId}
            onChange={setDestinoId}
            onAgregado={(d) => setListaDestinos((xs) => (xs.some((x) => x.id === d.id) ? xs.map((x) => (x.id === d.id ? { ...x, activo: true } : x)) : [...xs, d].sort((a, b) => a.nombre.localeCompare(b.nombre))))}
            disabled={guardando}
          />

          {!esPedido && (
            <label className="form-campo">
              <span className="etiqueta">Lista de precio</span>
              <select
                className="campo"
                value={listaId}
                onChange={(e) => setListaId(e.target.value ? Number(e.target.value) : '')}
              >
                {listas.map((l) => <option key={l.id} value={l.id}>{l.nombre}</option>)}
              </select>
            </label>
          )}

          {esPedido && (
            <label className="form-campo">
              <span className="etiqueta">Orden de compra del cliente</span>
              <input
                className="campo" type="text" maxLength={40}
                placeholder="PO-12345"
                value={ocCliente}
                onChange={(e) => setOcCliente(e.target.value)}
              />
            </label>
          )}

          <label className="form-campo">
            <span className="etiqueta">Moneda</span>
            <select className="campo" value={moneda} onChange={(e) => setMoneda(e.target.value as 'USD' | 'PEN')}>
              <option value="USD">Dólares (USD)</option>
              <option value="PEN">Soles (PEN)</option>
            </select>
          </label>

          {/*
            El tipo de cambio es SIEMPRE soles por dólar, esté el documento en
            la moneda que esté. Antes la etiqueta no lo decía y el campo se
            llenaba con un 1 en los documentos en soles, lo que hacía imposible
            convertirlos: el importe salía en soles rotulado como dólares.
          */}
          <label className="form-campo">
            <span className="etiqueta">Tipo de cambio (S/ por US$)</span>
            <input
              className="campo" type="number" step="0.001"
              min={TIPO_CAMBIO_MINIMO} max={TIPO_CAMBIO_MAXIMO}
              value={tipoCambio}
              data-fuente={tcFuente}
              onChange={(e) => { setTipoCambio(Number(e.target.value)); setTcFuente('manual'); }}
            />
            {revisarTipoCambio(tipoCambio) ? (
              //  076: con el valor de SUNAT del día, si ya se consultó (antes decía «ronda 3,75» fijo).
              <span className="form-aviso-campo">{revisarTipoCambio(tipoCambio, tcSunat
                ? { valor: tcSunat.clase === 'compra' ? tcSunat.compra : tcSunat.venta, publicado_el: tcSunat.publicado_el }
                : null)}</span>
            ) : tcConsulta?.estado === 'consultando' ? (
              <small data-tc="consultando">Consultando SUNAT…</small>
            ) : tcFuente === 'sunat' && tcSunat ? (
              <small data-tc="sunat">
                <b>SUNAT · {tcSunat.clase}</b> publicado el {tcSunat.publicado_el.split('-').reverse().join('/')}
                {Number.isFinite(tcSunat.compra) && (
                  <> · compra {num(tcSunat.compra, 3)} · venta {num(tcSunat.venta, 3)}</>
                )}
              </small>
            ) : (
              <small data-tc="manual">
                {tcConsulta?.estado === 'error' ? tcConsulta.texto : 'Escrito a mano.'}{' '}
                <button type="button" className="enlace-boton" onClick={() => void traerTipoCambioSunat()}>
                  Traer el de SUNAT
                </button>
              </small>
            )}
          </label>

          <label className="form-campo">
            <span className="etiqueta">Incoterm</span>
            <select
              className="campo"
              value={incoterm}
              onChange={(e) => setIncoterm(e.target.value as typeof incoterm)}
            >
              <option value="FOB">FOB · hasta subirlo al barco</option>
              <option value="CFR">CFR · flete incluido</option>
              <option value="CIF">CIF · flete y seguro</option>
              <option value="EXW">EXW · en planta</option>
              <option value="DAP">DAP · entregado en destino</option>
            </select>
          </label>

          {!esPedido && (
            <label className="form-campo">
              <span className="etiqueta">Validez (días)</span>
              <input
                className="campo" type="number" min="1" max="365"
                value={validez}
                onChange={(e) => setValidez(Number(e.target.value))}
              />
            </label>
          )}

          {/*
            La prioridad se marca en LOS DOS documentos, no solo en el pedido.
            La urgencia se conoce al cotizar —«lo necesito ya y te pago el
            100 %», que fue el ejemplo que puso el cliente— y al convertir la
            oferta en proforma viaja con ella. Antes se perdía justo en el
            documento que compromete la entrega.
          */}
          <label className="form-campo">
            <span className="etiqueta">Prioridad</span>
            <select
              className="campo"
              value={prioridad}
              onChange={(e) => setPrioridad(e.target.value as typeof prioridad)}
            >
              <option value="baja">Baja</option>
              <option value="normal">Normal</option>
              <option value="alta">Alta</option>
              <option value="urgente">Urgente</option>
            </select>
            {!esPedido && <small>Se conserva al convertir la cotización en pedido.</small>}
          </label>

          {esPedido && (
            <>
              <label className="form-campo" hidden>
                <span className="etiqueta">Prioridad</span>
                <select
                  className="campo"
                  value={prioridad}
                  onChange={(e) => setPrioridad(e.target.value as typeof prioridad)}
                >
                  <option value="baja">Baja</option>
                  <option value="normal">Normal</option>
                  <option value="alta">Alta</option>
                  <option value="urgente">Urgente</option>
                </select>
              </label>

              <label className="form-campo">
                <span className="etiqueta">Fecha de solicitud</span>
                <input
                  className="campo" type="date"
                  value={fechaSolicitada}
                  onChange={(e) => setFechaSolicitada(e.target.value)}
                />
              </label>

              <label className="form-campo">
                <span className="etiqueta">Fecha comprometida</span>
                <input
                  className="campo" type="date"
                  value={fechaComprometida}
                  min={fechaSolicitada}
                  onChange={(e) => setFechaComprometida(e.target.value)}
                />
                {fechaComprometida < fechaSolicitada && (
                  <span className="form-aviso-campo">No puede ser anterior a la solicitud.</span>
                )}
              </label>
            </>
          )}

          <label className="form-campo form-ancho">
            <span className="etiqueta">Observaciones</span>
            <input
              className="campo" type="text" maxLength={300}
              placeholder="Condiciones especiales, plazos de entrega, notas para el cliente…"
              value={observaciones}
              onChange={(e) => setObservaciones(e.target.value)}
            />
          </label>
        </div>
      </section>

      {/* ══════ ENTREGA Y PAGO (observaciones de octubre, puntos 4, 5 y 6) ══════
        La fecha tentativa es opcional: si está, orienta la planificación; si
        no, manda el plazo de la prioridad. El adelanto y la diferencia se
        calculan, no se escriben: así no se descuadran al cambiar una línea.
      */}
      {!esPedido && (
        <section className="panel mb-espacio" data-bloque="entrega-pago">
          <div className="panel-cabecera">
            <span className="panel-titulo">Entrega y pago</span>
            <span className="form-nota-cab">Viajan a la proforma al convertir</span>
          </div>
          <div className="form-rejilla">
            <label className="form-campo">
              <span className="etiqueta">Fecha tentativa de despacho <span className="form-etiqueta-opcional">opcional</span></span>
              <input
                className="campo" type="date" name="fecha_tentativa_despacho"
                min={esEdicion ? undefined : hoyISO()}
                value={fechaTentativa}
                onChange={(e) => setFechaTentativa(e.target.value)}
              />
              <small data-plazo={plazo.origen}>
                {plazo.origen === 'tentativa'
                  ? <>Manda esta fecha. Prioridad {plazo.texto.toLowerCase()}.</>
                  : <>Sin fecha: rige la prioridad ({plazo.texto.toLowerCase()}) → referencia <b>{plazo.fecha.split('-').reverse().join('/')}</b>.</>}
              </small>
            </label>

            <label className="form-campo">
              <span className="etiqueta">Forma de pago</span>
              <select className="campo" name="forma_pago" value={formaPago}
                      onChange={(e) => setFormaPago(e.target.value as FormaPago | '')}>
                <option value="">Sin definir</option>
                {(Object.keys(FORMAS_PAGO) as FormaPago[]).map((f) => (
                  <option key={f} value={f}>{FORMAS_PAGO[f]}</option>
                ))}
              </select>
            </label>

            <label className="form-campo">
              <span className="etiqueta">
                % de adelanto{formaPago && PIDE_ADELANTO.includes(formaPago as FormaPago) ? ' *' : ''}
              </span>
              <input className="campo" type="number" name="adelanto_pct" min="0" max="100" step="1"
                     value={adelantoPct}
                     onChange={(e) => setAdelantoPct(Number(e.target.value))} />
              <small>
                Adelanto: <b data-adelanto="monto">{dinero(adelanto.monto, moneda, 2)}</b> del total de {dinero(totales.total, moneda, 2)}
              </small>
            </label>

            <label className="form-campo">
              <span className="etiqueta">Monto efectivamente abonado <span className="form-etiqueta-opcional">opcional</span></span>
              <input className="campo" type="number" name="adelanto_abonado" min="0" step="0.01"
                     placeholder="Lo que el cliente ya depositó"
                     value={abonado}
                     onChange={(e) => setAbonado(e.target.value)} />
              {adelanto.diferencia !== null && (
                <small data-diferencia={adelanto.diferencia}
                       style={{ color: adelanto.diferencia < -0.005 ? 'var(--critico)' : adelanto.diferencia > 0.005 ? 'var(--atencion)' : 'var(--ok)' }}>
                  {adelanto.diferencia < -0.005
                    ? <>Faltan {dinero(-adelanto.diferencia, moneda, 2)} para completar el adelanto.</>
                    : adelanto.diferencia > 0.005
                      ? <>Abonó {dinero(adelanto.diferencia, moneda, 2)} más que el adelanto.</>
                      : <>El abono cubre el adelanto exacto.</>}
                </small>
              )}
            </label>
          </div>
        </section>
      )}

      {/* ══════ CERTIFICADO DE CAPTURA (083, punto 05 de Oliver) ══════
        Todos los documentos de exportación son obligatorios salvo este, que
        tiene un costo adicional y se negocia en cada venta (el mismo cliente
        puede pedirlo en una proforma y en otra no). Llega a la proforma
        («CATCH CERTIFICATE») y al contrato (documento F).
      */}
      <section className="panel mb-espacio" data-bloque="certificado-captura">
        <div className="panel-cabecera">
          <span className="panel-titulo">Documentos de exportación</span>
          <span className="form-nota-cab">Van a la proforma y al contrato</span>
        </div>
        <div style={{ padding: '.75rem 1rem' }}>
          <label style={{ display: 'flex', gap: '.55rem', alignItems: 'flex-start', cursor: 'pointer' }}>
            <input
              type="checkbox" name="certificado_captura" checked={certCaptura} style={{ marginTop: '.2rem' }}
              onChange={(e) => { setCertCaptura(e.target.checked); setCertTocado(true); }}
            />
            <span>
              <strong>Incluye certificado de captura (Catch Certificate)</strong>
              <br />
              <small style={{ color: 'var(--tinta-3)' }}>
                Tiene un costo adicional: márquelo solo si se negoció con el cliente. Los demás documentos
                (factura comercial, packing list, B/L, certificado sanitario y certificado de origen) van siempre.
                {esEdicion && edicion?.certificado_captura == null && !certTocado
                  ? ' Esta cotización es anterior a esta opción: mientras no la marque o desmarque, la proforma lo propone solo para destinos de la Unión Europea.'
                  : ''}
              </small>
            </span>
          </label>
        </div>
      </section>

      {/* ══════ CONTACTO ══════
        Opcional a propósito. Se pidió que no bloquee, y es lo correcto: una
        oferta que se cierra por teléfono no debería quedarse sin registrar
        porque falte el correo de alguien.

        Dos caminos, como se pidió: elegir uno de los que ya están dados de
        alta para ese cliente, o escribirlo aquí mismo sin tocar el maestro.
      */}
      <section className="panel mb-espacio">
        <div className="panel-cabecera">
          <span className="panel-titulo">
            Contacto
            <span className="form-etiqueta-opcional">opcional</span>
          </span>
          <span className="form-nota-cab">
            Se imprime en la cotización y viaja al pedido
          </span>
        </div>

        <div className="form-rejilla">
          <label className="form-campo form-ancho">
            <span className="etiqueta">Elegir de la agenda del cliente</span>
            <select
              className="campo"
              disabled={!clienteId}
              value={contacto.id ?? ''}
              onChange={(e) => {
                const id = e.target.value ? Number(e.target.value) : null;
                if (id === null) {
                  // «Escribir uno nuevo»: se conserva lo tecleado y se suelta
                  // la referencia al maestro.
                  setContacto((c) => ({ ...c, id: null }));
                  return;
                }
                const elegido = contactos.find((c) => c.id === id);
                if (elegido) {
                  setContacto({
                    id: elegido.id,
                    nombre: elegido.nombre,
                    cargo: elegido.cargo,
                    telefono: elegido.telefono,
                    email: elegido.email,
                  });
                }
              }}
            >
              <option value="">
                {clienteId
                  ? contactosDelCliente.length
                    ? '— Escribir uno nuevo —'
                    : 'Este cliente no tiene contactos: escríbalo abajo'
                  : 'Elija primero el cliente'}
              </option>
              {contactosDelCliente.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nombre}{c.cargo ? ` · ${c.cargo}` : ''}{c.principal ? '  (principal)' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="form-campo">
            <span className="etiqueta">Nombre</span>
            <input
              className="campo"
              placeholder="Nombre y apellido"
              value={contacto.nombre}
              onChange={(e) => setContacto({ ...contacto, nombre: e.target.value, id: null })}
            />
          </label>

          <label className="form-campo">
            <span className="etiqueta">Cargo</span>
            <input
              className="campo"
              placeholder="Jefe de Compras"
              value={contacto.cargo}
              onChange={(e) => setContacto({ ...contacto, cargo: e.target.value, id: null })}
            />
          </label>

          <label className="form-campo">
            <span className="etiqueta">Teléfono</span>
            <input
              className="campo"
              placeholder="+51 999 999 999"
              value={contacto.telefono}
              onChange={(e) => setContacto({ ...contacto, telefono: e.target.value, id: null })}
            />
          </label>

          <label className="form-campo">
            <span className="etiqueta">Correo</span>
            <input
              className="campo"
              type="email"
              placeholder="nombre@empresa.com"
              value={contacto.email}
              onChange={(e) => setContacto({ ...contacto, email: e.target.value, id: null })}
            />
          </label>
        </div>

        <p className="form-pie-seccion">
          {contacto.id
            ? 'Tomado de la agenda del cliente. Si lo modifica aquí, el cambio queda solo en este documento y el maestro no se toca.'
            : 'Escrito solo para este documento. Para reutilizarlo, agréguelo en Configuración → Contactos y cuentas.'}
        </p>
      </section>

      {/* ══════ CUENTAS DE COBRO ══════
        Son las de Santa Mónica: donde se le dice al cliente que pague. La de
        detracción solo tiene sentido para el cliente nacional, así que se
        propone sola en ese caso.
      */}
      <section className="panel mb-espacio">
        <div className="panel-cabecera">
          <span className="panel-titulo">
            Cuentas de cobro
            <span className="form-etiqueta-opcional">opcional</span>
          </span>
          <span className="form-nota-cab">
            {cuentasElegidas.length === 0
              ? 'Ninguna elegida: el documento saldrá sin datos de pago'
              : `${cuentasElegidas.length} se imprimirán en el documento`}
          </span>
        </div>

        {cuentas.length === 0 ? (
          <p className="form-pie-seccion">
            No hay cuentas dadas de alta. Se agregan en Configuración → Contactos y cuentas.
          </p>
        ) : (
          <div className="cuentas-rejilla">
            {cuentas.map((c) => {
              const elegida = cuentasElegidas.includes(c.id);
              return (
                <label key={c.id} className="cuenta-tarjeta" data-elegida={elegida ? 'si' : undefined}>
                  <input
                    type="checkbox"
                    checked={elegida}
                    onChange={() => alternarCuenta(c.id)}
                  />
                  <span className="cuenta-cuerpo">
                    <span className="cuenta-titulo">
                      <strong>{c.banco}</strong>
                      <span className={`pill ${c.tipo === 'detraccion' ? 'pill-atencion' : 'pill-neutro'}`}>
                        {c.tipo === 'detraccion' ? 'Detracción' : c.moneda}
                      </span>
                    </span>
                    <span className="cuenta-numero">{c.numero}</span>
                    {c.cci && <span className="cuenta-dato">CCI {c.cci}</span>}
                    {c.swift && <span className="cuenta-dato">SWIFT {c.swift}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        )}

        <p className="form-pie-seccion">
          La cuenta de <strong>detracción</strong> solo hace falta para la venta nacional: es donde
          el comprador peruano deposita el porcentaje que le retiene a la operación. A un cliente
          del extranjero no le sirve de nada, así que no se le propone.
        </p>
      </section>

      {/* ══════ PRODUCTOS ══════ */}
      <section className="panel mb-espacio">
        <div className="panel-cabecera">
          <span className="panel-titulo">Productos · {lineas.length} línea(s)</span>
          <span className="form-nota-cab">El precio se resuelve solo según cliente y volumen</span>
        </div>

        {/*
          El buscador es un combobox de verdad, no una caja con una lista
          debajo: los atributos aria- son lo que hace que un lector de pantalla
          anuncie cuántos resultados hay y cuál está marcado. Sin ellos, para
          quien no ve la pantalla esto no existe.
        */}
        {/*
          Filtros segmentables (Isaac 03/12): cada casilla se escribe o se elige
          de su lista, y las listas se encadenan. Con uno puesto, los productos
          salen sin escribir nada en el buscador.
        */}
        <div className="form-filtros-producto" data-bloque="filtros-producto">
          {CAMPOS_FILTRO.map((k) => (
            <label key={k} className="form-campo">
              <span className="etiqueta">{TITULO_FILTRO[k]}</span>
              <input
                className="campo"
                name={`filtro_${k}`}
                list={`${idFiltros}-${k}`}
                value={filtros[k]}
                placeholder="Todos"
                autoComplete="off"
                disabled={!clienteId}
                onChange={(e) => filtrar(k, e.target.value)}
                onFocus={abrirLista}
                onBlur={cerrarLista}
              />
              <datalist id={`${idFiltros}-${k}`}>
                {opcionesFiltro[k].map((o) => <option key={o} value={o} />)}
              </datalist>
            </label>
          ))}
          <div className="form-filtros-acciones">
            <label className="form-check">
              <input type="checkbox" name="filtro_stock" checked={soloStock} disabled={!clienteId}
                     onChange={(e) => { setSoloStock(e.target.checked); setActivo(0); abrirLista(); }} />
              Solo con stock
            </label>
            {conFiltros && (
              <button type="button" className="btn btn-sutil btn-chico" data-accion="limpiar-filtros"
                      onClick={() => { setFiltros(FILTROS_VACIOS); setSoloStock(false); setActivo(0); }}>
                Limpiar filtros
              </button>
            )}
          </div>
        </div>

        <div className="form-buscador">
          <Icono nombre="buscar" tamano={15} className="form-buscador-lupa" />
          <input
            ref={cajaBusqueda}
            className="campo form-buscador-input"
            type="search"
            role="combobox"
            aria-expanded={abierto && resultados.length > 0}
            aria-controls={idResultados}
            aria-autocomplete="list"
            aria-activedescendant={
              abierto && resultados[activo] ? `${idResultados}-${resultados[activo].id}` : undefined
            }
            placeholder={
              clienteId
                ? conFiltros
                  ? 'Afine con más palabras, o elija de la lista de abajo…'
                  : 'Busque por SKU, especie, formato, corte o presentación…'
                : 'Elija primero el cliente'
            }
            value={busqueda}
            disabled={!clienteId}
            onChange={(e) => escribir(e.target.value)}
            onFocus={abrirLista}
            onKeyDown={teclear}
            // Se cierra con un respiro para que el clic en un resultado llegue
            // antes: si se cierra al instante, el botón desaparece bajo el dedo.
            onBlur={cerrarLista}
          />

          {abierto && resultados.length > 0 && (
            <ul className="form-resultados" id={idResultados} role="listbox">
              {totalResultados > resultados.length && (
                <li className="form-res-vacio" data-aviso="mas-resultados">
                  Se ven {resultados.length} de {totalResultados}. Escriba más o use otro filtro para acortar la lista.
                </li>
              )}
              {resultados.map((u, i) => {
                const vivo = datoVivo(u.id);
                // Mientras no llega la respuesta del servidor se muestra el
                // dato del catálogo: es preferible un número de hace un rato
                // que un hueco en blanco.
                const disponible = vivo ? vivo.disponible_kg : u.disponible_kg;
                const esperando = consultandoVivo && !vivo;

                return (
                  <li key={u.id} id={`${idResultados}-${u.id}`} role="option" aria-selected={i === activo}>
                    <button
                      type="button"
                      data-activo={i === activo ? 'si' : undefined}
                      onMouseEnter={() => setActivo(i)}
                      onClick={() => agregar(u)}
                    >
                      <span className="form-res-sku">{resaltar(u.sku, busqueda)}</span>

                      <span className="form-res-nombre">
                        {resaltar(`${u.especie} · ${u.formato} · ${u.corte}`, busqueda)}
                        <small>
                          {resaltar(u.presentacion, busqueda)}
                          {u.congelamiento ? ` · ${u.congelamiento}` : ''}
                        </small>

                        {/* La vista previa: lo que hace falta saber ANTES de
                            agregarlo, para no tener que abrir otra pantalla. */}
                        <span className="form-res-datos">
                          {vivo?.precio_tm ? (
                            <span className="form-res-dato" data-tipo="precio">
                              {dinero(vivo.precio_tm, moneda, 2)} / TM
                            </span>
                          ) : vivo ? (
                            <span className="form-res-dato" data-tipo="aviso">Sin precio de lista</span>
                          ) : null}

                          {vivo && vivo.bultos > 0 && (
                            <span className="form-res-dato">{num(vivo.bultos)} bultos</span>
                          )}

                          {vivo && vivo.reservado_kg > 0 && (
                            <span className="form-res-dato" data-tipo="aviso">
                              {tm(vivo.reservado_kg)} TM apartadas
                            </span>
                          )}

                          {vivo && vivo.almacenes.length > 0 && (
                            <span className="form-res-dato" data-tipo="lugar">
                              {vivo.almacenes.slice(0, 2).join(', ')}
                              {vivo.almacenes.length > 2 ? ` +${vivo.almacenes.length - 2}` : ''}
                            </span>
                          )}

                          {vivo?.meses_lote_antiguo != null && vivo.meses_lote_antiguo >= 12 && (
                            <span className="form-res-dato" data-tipo="antiguo">
                              lote de {num(vivo.meses_lote_antiguo, 0)} meses
                            </span>
                          )}
                        </span>
                      </span>

                      <span
                        className={`form-res-stock ${disponible > 0 ? 'hay' : 'nohay'}`}
                        data-esperando={esperando ? 'si' : undefined}
                      >
                        {disponible > 0 ? `${tm(disponible)} TM` : 'sin stock'}
                        {vivo && <small className="form-res-vivo">en vivo</small>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {abierto && clienteId && (busqueda.trim().length >= 2 || conFiltros) && resultados.length === 0 && (
            <ul className="form-resultados" id={idResultados} role="listbox">
              <li className="form-res-vacio">
                {conFiltros
                  ? 'Ningún producto cumple estos filtros. Quite alguno con «Limpiar filtros».'
                  : <>No hay ningún producto que coincida con «{busqueda.trim()}». Pruebe con el corte
                    («anillas»), la especie («pota») o el formato («laminado»).</>}
              </li>
            </ul>
          )}
        </div>

        {lineas.length === 0 ? (
          <div className="vacio">
            <strong>Sin productos todavía</strong>
            <span>Busque arriba por código de SKU, corte o especie y haga clic para agregarlo.</span>
          </div>
        ) : (
          <div className="tabla-envoltorio" style={{ border: 'none', borderRadius: 0 }}>
            <table className="datos">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th className="num">Cantidad (TM)</th>
                  <th className="num">Disponible</th>
                  <th className="num">Precio lista</th>
                  <th className="num">Desc. %</th>
                  <th className="num">Precio final</th>
                  <th className="num">Importe</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {lineas.map((l, i) => {
                  const u = unidades.find((x) => x.id === l.sku_presentacion_id);
                  const importe = l.cantidad_tm * l.precio_tm * (1 - l.descuento_pct / 100);
                  /* Isaac (30/11): con sacos alternativos, el stock de esas presentaciones
                     (mismo producto y congelamiento) también sirve para esta línea. */
                  const kgAlternativos = sacosAlternativos && u
                    ? unidades.filter((x) => x.sku_id === u.sku_id && x.id !== u.id
                        && (l.sacos_alternativos_kg ?? []).includes(x.peso_bulto_kg))
                        .reduce((t, x) => t + x.disponible_kg, 0)
                    : 0;
                  const excede = l.cantidad_tm * 1000 > l.disponible_kg + kgAlternativos;
                  //  Por encima del tope, salvo que ya estuviera autorizado hasta ese % (al editar).
                  const descAlto = l.descuento_pct > topeDescuento
                    && !(l.descuento_autorizado_pct != null && l.descuento_pct <= l.descuento_autorizado_pct);
                  return (
                    <tr key={l.clave} data-alerta={excede || descAlto ? 'si' : 'no'}>
                      <td>
                        <span className="mono" style={{ color: 'var(--tinta-3)' }}>{u?.sku}</span>{' '}
                        {u?.especie} · {u?.formato}
                        <br />
                        <span style={{ color: 'var(--tinta-3)', fontSize: '.74rem' }}>
                          {u?.corte} · {u?.presentacion}
                        </span>
                        {sacosAlternativos && u && (
                          <SacosDeLinea
                            unidad={u}
                            unidades={unidades}
                            marcados={l.sacos_alternativos_kg ?? []}
                            onCambio={(kg) => actualizar(l.clave, { sacos_alternativos_kg: kg })}
                          />
                        )}
                      </td>
                      <td className="num">
                        <input
                          className="campo form-mini"
                          type="number" min="0.001" step="0.5"
                          value={l.cantidad_tm}
                          onChange={(e) => actualizar(l.clave, { cantidad_tm: Number(e.target.value) })}
                          onBlur={(e) => recalcularPrecio(l.clave, Number(e.target.value))}
                        />
                      </td>
                      <td className="num">
                        <span style={{ color: excede ? 'var(--atencion)' : 'var(--tinta-3)' }}>
                          {tm(l.disponible_kg)} TM
                        </span>
                        {kgAlternativos > 0 && (
                          <><br /><small style={{ color: 'var(--tinta-3)', fontSize: '.7rem' }} title="Stock de los sacos alternativos marcados">
                            + {tm(kgAlternativos)} TM en sacos alternativos
                          </small></>
                        )}
                        {excede && <><br /><span className="pill pill-atencion">Excede</span></>}
                      </td>
                      <td className="num">
                        {l.consultando ? <span className="cargando">…</span> : num(l.precio_lista_tm, 2)}
                      </td>
                      <td className="num">
                        <input
                          className="campo form-mini"
                          type="number" min="0" max="100" step="0.5"
                          value={l.descuento_pct}
                          onChange={(e) => actualizar(l.clave, { descuento_pct: Number(e.target.value) })}
                        />
                        {descAlto && !puedeAutorizarDescuento && (
                          <><br /><span className="pill pill-critico">Requiere autorización</span></>
                        )}
                      </td>
                      <td className="num">
                        <input
                          className="campo form-mini form-mini-ancho"
                          type="number" min="0" step="0.01"
                          value={l.precio_tm}
                          onChange={(e) => actualizar(l.clave, { precio_tm: Number(e.target.value) })}
                        />
                      </td>
                      <td className="num"><strong>{dinero(importe, moneda, 2)}</strong></td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sutil form-quitar"
                          onClick={() => quitar(l.clave)}
                          aria-label={`Quitar la línea ${i + 1}`}
                          title="Quitar esta línea"
                        >
                          <Icono nombre="papelera" tamano={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ══════ BARRA DE TOTALES ══════ */}
      <div className="form-totales">
        <div className="form-totales-cifras">
          <div><span>Toneladas</span><strong>{num(totales.toneladas, 3)} TM</strong></div>
          <div><span>Subtotal</span><strong>{dinero(totales.subtotal, moneda, 2)}</strong></div>
          <div>
            <span>{esNacional ? `IGV (${igv} %)` : 'IGV (exportación: no aplica)'}</span>
            <strong>{dinero(totales.impuesto, moneda, 2)}</strong>
          </div>
          <div className="destacado"><span>Total</span><strong>{dinero(totales.total, moneda, 2)}</strong></div>
        </div>
        <div className="form-totales-acciones">
          <Link href={rutaVolver} className="btn btn-secundario">Cancelar</Link>
          <button type="button" className="btn btn-primario" onClick={guardar} disabled={guardando}>
            <Icono nombre="guardar" tamano={15} />
            {guardando ? 'Guardando…' : textoGuardar}
          </button>
        </div>
      </div>

      {mensaje && (
        <p className={mensaje.ok ? 'form-mensaje ok' : 'form-mensaje error'} role="status">
          {mensaje.texto}
        </p>
      )}
    </div>
  );
}
