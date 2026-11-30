/**
 * ============================================================================
 *  DOCUMENTOS IMPRIMIBLES · cotización, proforma, factura y boleta
 * ============================================================================
 *  Los cuatro documentos que salen del sistema hacia fuera —hacia el cliente,
 *  hacia la aduana, hacia el contador— se arman aquí, en un solo sitio.
 *
 *  ¿POR QUÉ UNO SOLO Y NO CUATRO?
 *  Porque los cuatro dicen lo mismo con distinto encabezado: quién vende,
 *  quién compra, qué, cuánto, a qué precio y cuánto suma. Si cada uno se
 *  armara por su cuenta, el día que cambie el RUC de la empresa habría que
 *  acordarse de cambiarlo en cuatro lugares, y en el cuarto no se acordaría
 *  nadie.
 *
 *  LA VERIFICACIÓN NO ES DECORATIVA
 *  Un documento que dice algo distinto de lo que dice el sistema es peor que
 *  no tener documento: se manda al cliente, se cobra otra cifra, y cuando se
 *  descubre ya se firmó. Así que antes de imprimir se comprueba:
 *
 *    · que los importes de cada línea cuadren con cantidad × precio - descuento
 *    · que la suma de las líneas cuadre con el subtotal guardado
 *    · que subtotal + IGV cuadre con el total guardado
 *    · que no falte nada obligatorio: RUC del emisor, datos del comprador,
 *      al menos una línea, cantidades y precios con sentido
 *    · que el impuesto corresponda: una exportación peruana no lleva IGV
 *
 *  Lo que impide emitir se devuelve como ERROR; lo que hay que mirar pero no
 *  invalida el documento, como AVISO —y se imprime dentro, para que quien lo
 *  recibe lo vea y no quede escondido en una pantalla.
 * ============================================================================
 */
import { crearClienteServidor } from '@/lib/supabase/servidor';
import { fecha } from '@/lib/formato';
import { desplazarDias, HUSO_OPERACION } from '@/lib/fechas';
import {
  nombreComercial, tallaImpresa, bultosDe, puertoDestino, llevaCertificadoCaptura, fechaEnIngles,
} from '@/lib/productoDocumento';
import { resolverFirmante } from '@/lib/firmanteDocumento';
//  085 · Los datos del cliente fijados en la cotización (y heredados por el pedido).
import { clienteDelDocumento } from '@/lib/datosClienteDocumento';
import { leerSacosAlternativos } from '@/lib/sacosAlternativos';

export type TipoDocumento = 'cotizacion' | 'proforma' | 'factura' | 'boleta';

/** Céntimo de tolerancia: los decimales de la base y los de aquí redondean distinto. */
const TOLERANCIA = 0.02;

export type LineaDocumento = {
  n: number;
  codigo: string;
  descripcion: string;
  presentacion: string;
  cantidadTm: number;
  precioTm: number;
  descuentoPct: number;
  importe: number;

  /*
   * ---- Lo que además necesita una proforma de exportación ----
   * El comercio internacional de congelados no habla en toneladas: habla en
   * KILOS y en precio por kilo, y describe cada línea por cuántos sacos van,
   * cómo viene partido cada saco y de qué talla es el producto. Son los
   * mismos números mirados con otra unidad, así que se derivan aquí y no se
   * vuelven a calcular en el dibujo.
   */
  pesoNetoKg: number;
  precioKg: number;
  /** Cuántos sacos. Es lo primero que cuenta el almacén del comprador. */
  bultos: number;
  pesoBultoKg: number;
  /** 093 · Otros pesos de saco que el cliente acepta para esta línea («BAGS OF 20 KG/28 KG»). */
  sacosAlternativosKg: number[];
  /** Cómo viene partido el saco por dentro. Puede faltar. */
  bloques: number | null;
  pesoBloqueKg: number | null;
  /**
   * La talla tal como se imprime: «1000-UP» en el filete, «50CM-UP» en los
   * reproductores (083: si el maestro no la tiene, se lee del corte). Define
   * el precio, así que va aparte.
   */
  talla: string | null;
  /** El mismo producto en los tres idiomas que entiende una aduana. */
  cientifico: string;
  /**
   * El nombre comercial (083, productoDocumento.ts): el del formato, salvo los
   * reproductores, que llevan el suyo con su condición de punta.
   */
  ingles: string;
  espanol: string;
  /** Tentáculo sexual: cambia el nombre, la unidad de la talla y el empaque del contrato. */
  reproductor: boolean;
};

/**
 * Todo lo que una proforma de exportación lleva y una factura local no.
 *
 * No es adorno: sin el CEU de la planta el banco del comprador no acepta el
 * documento, sin la zona FAO no se certifica el origen y sin la tolerancia
 * cualquier embarque incumple el contrato, porque la pesca no da kilos
 * exactos.
 */
export type ProformaExportacion = {
  fda: string;
  ceu: string;
  telefono: string;
  fax: string;
  web: string;

  paisOrigen: string;
  zonaPesca: string;
  puertoEmbarque: string;
  puertoDescarga: string;

  /** «CFR DALIAN, CHINA»: el incoterm no se entiende sin su destino. */
  incotermCompleto: string;
  contenedorTipo: string;
  contenedores: number;
  toleranciaPct: number;
  /** «AUGUST 2026». El comprador acepta el mes, no el día. */
  mesEmbarque: string;

  /** La fecha de la proforma en inglés, como el modelo: «November 03, 2026». */
  fechaTexto: string;
  /** El incoterm suelto, para el rótulo de la columna: «UNIT PRICE / CFR USD/KGS». */
  incoterm: string;
  /** 083 · Si lleva certificado de captura (se decide en la cotización). */
  certificadoCaptura: boolean;

  /** Qué parte se cobra por adelantado; el resto va contra documentos. */
  adelantoPct: number;

  documentos: string[];
  condiciones: string[];

  /**
   * Quién firma por la empresa. Un contrato de venta dice quién se obliga: el
   * comprador y su banco necesitan saber que quien firmó tenía facultad para
   * hacerlo, y una raya sin nombre no lo dice.
   */
  firmante: {
    nombre: string;
    cargo: string;
    /** La firma escaneada, incrustada. Vacía significa «se firma a mano». */
    firma: string;
    /** 083 · Por qué firma esta persona (quien aprobó la cotización, o Gerencia). */
    motivo: string;
  } | null;
};

/** La persona del cliente a la que va dirigido el documento. */
export type ContactoImpreso = {
  nombre: string;
  cargo: string;
  telefono: string;
  email: string;
};

/** Una cuenta de cobro tal como se imprime. */
export type CuentaImpresa = {
  banco: string;
  tipo: 'corriente' | 'ahorros' | 'detraccion';
  moneda: string;
  numero: string;
  cci: string;
  swift: string;
  /** A nombre de quién está la cuenta. El banco emisor lo compara. */
  titular: string;
  /** Dirección de la sucursal: sin ella no se completa una transferencia internacional. */
  direccionBanco: string;
};

export type Documento = {
  tipo: TipoDocumento;
  /** «FACTURA», «BOLETA DE VENTA», «COTIZACIÓN», «PROFORMA INVOICE». */
  titulo: string;
  numero: string;
  /** Sello diagonal sobre el documento: ANULADA, VENCIDA, BORRADOR. */
  sello: string | null;

  emisor: { razonSocial: string; ruc: string; direccion: string; marca: string };
  receptor: {
    razonSocial: string;
    /** Dirección fiscal completa: la aduana de destino la compara con el B/L. */
    direccion: string;
    identificacion: string;
    etiquetaIdentificacion: string;
    pais: string;
    contacto: string;
    email: string;
  };

  /** Pares etiqueta/valor de la cabecera. Cambian según el documento. */
  datos: { etiqueta: string; valor: string }[];

  lineas: LineaDocumento[];
  totales: { subtotal: number; descuento: number; igv: number; igvPct: number; total: number };
  moneda: 'USD' | 'PEN';

  /**
   * A quién va dirigido dentro de la empresa del cliente. Puede faltar: se
   * pidió que esta sección no bloqueara nada, así que el documento sale igual
   * sin ella.
   */
  contacto: ContactoImpreso | null;

  /**
   * Dónde pagar. También puede venir vacío; en ese caso el documento
   * simplemente no lleva el bloque, y la verificación lo anota como
   * observación para que alguien lo mire antes de enviarlo.
   */
  cuentas: CuentaImpresa[];

  /**
   * Los datos de exportación. Solo lo llevan las proformas que salen del país:
   * cuando está, el documento se dibuja con la estructura del contrato de
   * venta internacional; cuando falta, con la del documento local.
   */
  exportacion: ProformaExportacion | null;

  /** Texto legal y condiciones que van al pie. */
  notas: string[];
  observaciones: string | null;

  /** Resultado de la verificación. */
  errores: string[];
  avisos: string[];
};

/* ==========================================================================
   AYUDANTES
   ========================================================================== */

function uno<T>(v: unknown): T | undefined {
  return (Array.isArray(v) ? v[0] : v) as T | undefined;
}

const redondear = (n: number) => Math.round(n * 100) / 100;

/**
 * ¿La mercadería sale del país? Lo dice el DESTINO del pedido; el país del
 * cliente solo si no hay destino. Isaac (25/11): SM26-391, a Shidao (China),
 * salió con el formato nacional y con IGV porque el cliente chino quedó
 * grabado como «Perú» (era lo que proponía el formulario de cliente).
 */
const esVentaAlExterior = (destinoPais: unknown, clientePais: unknown) => {
  const destino = String(destinoPais ?? '').trim();
  return destino ? destino !== 'Perú' : String(clientePais ?? '') !== 'Perú';
};

/**
 * Lo que lleva un contenedor reefer de 40' en la práctica: 27 TM netas. En el
 * Excel de Almacén (24-11) el 90 % de los 757 contenedores despachados va a
 * 27 000 kg o menos, y 249 llevan más de 1 342 sacos: el límite es el peso,
 * no los sacos (un saco de 30 kg no ocupa lo mismo que uno de 20).
 */
const TM_POR_CONTENEDOR = 27;

/**
 * Unos kilos de más no piden otro contenedor: hasta un 2 % sobre las 27 TM
 * por contenedor entra en la tolerancia del contrato (±10 %). SM26-390:
 * 675.7 TM son 25 FCL, no 26 por 0.7 TM (29 kg por contenedor).
 */
const HOLGURA_CONTENEDOR = 1.02;

/** ¿Es un RUC peruano? Once dígitos, ni más ni menos. */
const esRucPeruano = (id: string | null | undefined) => !!id && /^[0-9]{11}$/.test(id.trim());

/**
 * La fecha en dd/mm/aaaa, igual que en pantalla.
 *
 * Antes se leía con `getDate()` sobre `new Date(v)`, que usa el huso de la
 * MÁQUINA: en Vercel (UTC) una marca de la noche de Lima salía con el día
 * siguiente, y en una máquina de Lima una fecha sin hora («2026-05-26») salía
 * el día anterior. Se delega en `fecha()` de formato.ts, que reordena las
 * fechas de calendario tal cual y lleva los instantes a la hora de Lima.
 */
function fechaCorta(v: string | null | undefined): string {
  return fecha(v);
}

/**
 * Los datos de la empresa que emite. Viven en Parámetros y no en el código
 * justamente para que cambiar una dirección no requiera un despliegue.
 */
/**
 * Los datos de la empresa que emite.
 *
 * DOS DIRECCIONES, NO UNA.
 * La ficha de SUNAT tiene el domicilio fiscal en Surco (Lima) y la planta está
 * en Paita. No es que una sea la buena: cada documento lleva la suya.
 *
 *   · `fiscal`  → factura y boleta. Es obligatorio y SUNAT lo valida contra su
 *                 padrón; una factura con la dirección de la planta es una
 *                 factura observable.
 *   · `planta`  → proforma y cotización. Es la planta habilitada, la del FDA y
 *                 el CEU, y la que busca la autoridad sanitaria del comprador.
 *
 * Se resuelve aquí y no en cada pantalla para que nadie tenga que acordarse de
 * cuál toca: quien pide el emisor dice qué documento está armando.
 */
async function cargarEmisor(cual: 'fiscal' | 'planta') {
  const supabase = await crearClienteServidor();
  const { data } = await supabase
    .from('parametros')
    .select('clave, valor')
    .in('clave', ['empresa_razon_social', 'empresa_ruc', 'empresa_direccion_planta',
                  'empresa_domicilio_fiscal', 'empresa_marca']);

  const p = new Map((data ?? []).map((x) => [x.clave as string, String(x.valor ?? '')]));
  return {
    razonSocial: p.get('empresa_razon_social') ?? '',
    ruc: p.get('empresa_ruc') ?? '',
    direccion:
      cual === 'fiscal'
        ? (p.get('empresa_domicilio_fiscal') ?? p.get('empresa_direccion_planta') ?? '')
        : (p.get('empresa_direccion_planta') ?? ''),
    marca: p.get('empresa_marca') ?? '',
  };
}

/**
 * Los parámetros que solo necesita una proforma de exportación.
 *
 * Se leen aparte y no junto al emisor porque un comprobante local no los
 * necesita: no tiene sentido consultarlos para emitir una boleta.
 */
async function cargarParametrosExportacion() {
  const supabase = await crearClienteServidor();
  const { data } = await supabase
    .from('parametros')
    .select('clave, valor')
    .in('clave', ['empresa_fda', 'empresa_ceu', 'empresa_telefono', 'empresa_fax',
                  'empresa_web', 'pais_origen', 'zona_pesca', 'puerto_embarque',
                  'proforma_documentos', 'proforma_condiciones',
                  // 083 · Lo que la proforma usa cuando el pedido no lo trae.
                  'proforma_tolerancia_pct', 'contenedor_filas', 'contenedor_sacos_por_fila']);
  return new Map((data ?? []).map((x) => [x.clave as string, String(x.valor ?? '')]));
}

/** Los meses en inglés: la proforma dice «AUGUST 2026», no «08/2026». */
const MESES_EN = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
                  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

function mesEnIngles(v: string | null | undefined): string {
  if (!v) return '';
  /*
   * Se lee el texto «AAAA-MM-DD» tal cual. Con new Date(), el 1 de febrero era
   * la medianoche UTC, o sea el 31 de enero en Lima, y la proforma decía
   * «JANUARY». Lo destapó el contrato, que usa el mismo mes.
   */
  const m = /^(\d{4})-(\d{2})/.exec(String(v));
  // «NOVEMBER, 2026», con la coma, como la proforma y el contrato del modelo.
  return m ? `${MESES_EN[Number(m[2]) - 1]}, ${m[1]}` : '';
}

/**
 * Una lista guardada como texto separado por barras. Se usa para los
 * documentos que se emiten y para las condiciones del contrato: son listas que
 * el cliente edita desde Configuración, y una tabla entera para cinco líneas
 * de texto sería más ceremonia que dato.
 */
const listaDeParametro = (v: string | undefined) =>
  (v ?? '').split('|').map((x) => x.trim()).filter(Boolean);

/**
 * Las columnas del producto que necesitan los documentos. Se escribe una sola
 * vez porque las tres consultas —cotización, proforma y comprobante— tienen
 * que pedir EXACTAMENTE lo mismo: si una se queda corta, su documento sale sin
 * el nombre científico y nadie lo nota hasta que la aduana lo devuelve.
 *
 * Va como constante y no concatenada dentro de cada `.select()` porque
 * Supabase deduce los tipos del literal: partirlo rompe la inferencia.
 */
export const CAMPOS_PRODUCTO =
  'sku_presentaciones(skus(codigo, corte, talla, nombre_comercial_en, nombre_comercial_es, especies(nombre, nombre_cientifico, nombre_ingles), formatos(nombre, nombre_ingles, descripcion_es, descripcion_en)), presentaciones(descripcion, peso_bulto_kg, bloques_por_bulto, peso_bloque_kg))';

/**
 * Arma una línea completa a partir de la fila de la base.
 *
 * Aquí se hace la conversión que separa un documento local de uno de
 * exportación: el sistema guarda TONELADAS y precio por tonelada, porque así
 * se planifica la producción; el comercio internacional trabaja en KILOS y
 * precio por kilo, porque así se pactan los contratos y así lo pide el banco.
 *
 * Son el mismo número —mil kilos por tonelada— pero convertirlo en el sitio
 * donde se dibuja sería repetirlo tres veces y equivocarse en una.
 */
function construirLinea(
  fila: { cantidad_tm: unknown; precio_tm: unknown; descuento_pct?: unknown; sku_presentaciones?: unknown; sacos_alternativos_kg?: unknown },
  n: number
): LineaDocumento {
  const sp = uno<Record<string, unknown>>(fila.sku_presentaciones);
  const sku = uno<Record<string, unknown>>(sp?.skus);
  const pres = uno<Record<string, unknown>>(sp?.presentaciones);
  const especie = uno<Record<string, unknown>>(sku?.especies);
  const formato = uno<Record<string, unknown>>(sku?.formatos);

  const cantidadTm = Number(fila.cantidad_tm ?? 0);
  const precioTm = Number(fila.precio_tm ?? 0);
  const descuentoPct = Number(fila.descuento_pct ?? 0);

  const pesoNetoKg = redondear(cantidadTm * 1000);
  const pesoBultoKg = Number(pres?.peso_bulto_kg ?? 0);

  /*
   * Los sacos, al entero más cercano (083, como la proforma del modelo:
   * 19 000 kg en sacos de 30 son 633, no 634). Antes se redondeaba hacia
   * arriba y la proforma no coincidía con la que escribe Santa Mónica.
   */
  const bultos = bultosDe(pesoNetoKg, pesoBultoKg);

  /* 083 · El nombre y la talla que se imprimen (reproductores incluidos). */
  const nombre = nombreComercial({
    corte: sku?.corte as string,
    formatoEn: formato?.descripcion_en as string,
    formatoEs: formato?.descripcion_es as string,
    propioEn: sku?.nombre_comercial_en as string,
    propioEs: sku?.nombre_comercial_es as string,
  });

  return {
    n,
    codigo: String(sku?.codigo ?? '—'),
    descripcion: [especie?.nombre, formato?.nombre, sku?.corte].filter(Boolean).join(' · '),
    presentacion: String(pres?.descripcion ?? '—'),
    cantidadTm,
    precioTm,
    descuentoPct,
    importe: redondear(cantidadTm * precioTm * (1 - descuentoPct / 100)),

    pesoNetoKg,
    // El precio por kilo se redondea a cuatro decimales, no a dos: a 1,70
    // US$/kg, dos decimales en el precio se convierten en cientos de dólares
    // de diferencia sobre un contenedor.
    precioKg: Math.round((precioTm / 1000) * (1 - descuentoPct / 100) * 10000) / 10000,
    bultos,
    pesoBultoKg,
    sacosAlternativosKg: leerSacosAlternativos(fila.sacos_alternativos_kg),
    bloques: pres?.bloques_por_bulto == null ? null : Number(pres.bloques_por_bulto),
    pesoBloqueKg: pres?.peso_bloque_kg == null ? null : Number(pres.peso_bloque_kg),
    talla: tallaImpresa(sku?.talla as string, sku?.corte as string),
    cientifico: String(especie?.nombre_cientifico ?? ''),
    /*
     * El nombre comercial se lee TAL COMO ESTÁ ESCRITO en el maestro, no se
     * arma pegando especie y formato. Armarlo daba «POTA LAMINADO CONGELADAS»:
     * el castellano concuerda, y además el nombre comercial no siempre es la
     * suma de sus partes —el laminado de pota se vende como GIANT SQUID
     * SHEETS—. Se escribe una vez, bien, y el cliente lo corrige si su
     * comprador lo llama de otra manera.
     *
     * 083 · Salvo los reproductores, que comparten formato (TENTÁCULO) con los
     * rejos pero se venden como SEXUAL TENTACLES, con o sin punta.
     */
    ingles: nombre.en,
    espanol: nombre.es,
    reproductor: nombre.reproductor,
  };
}

/**
 * Arma el contacto a partir de la copia que guarda el propio documento.
 *
 * Se usa la COPIA y no el maestro a propósito: si el jefe de compras cambió de
 * cargo el mes pasado, la cotización que se le mandó en enero debe seguir
 * diciendo el cargo que decía en enero.
 */
function contactoDe(fila: Record<string, unknown>): ContactoImpreso | null {
  const nombre = String(fila.contacto_nombre ?? '').trim();
  if (!nombre) return null;
  return {
    nombre,
    cargo: String(fila.contacto_cargo ?? '').trim(),
    telefono: String(fila.contacto_telefono ?? '').trim(),
    email: String(fila.contacto_email ?? '').trim(),
  };
}

/** Las cuentas elegidas para este documento, en el orden en que se imprimen. */
function cuentasDe(filas: unknown): CuentaImpresa[] {
  const lista = (filas ?? []) as { cuentas_bancarias?: unknown }[];
  return lista
    .map((f) => uno<Record<string, unknown>>(f.cuentas_bancarias))
    .filter(Boolean)
    .map((c) => ({
      banco: String(c!.banco ?? ''),
      tipo: String(c!.tipo ?? 'corriente') as CuentaImpresa['tipo'],
      moneda: String(c!.moneda ?? ''),
      numero: String(c!.numero ?? ''),
      cci: String(c!.cci ?? ''),
      swift: String(c!.swift ?? ''),
      titular: String(c!.titular ?? ''),
      direccionBanco: String(c!.direccion_banco ?? ''),
    }))
    // La de detracción va siempre al final: es la excepción, no la principal.
    .sort((a, b) => Number(a.tipo === 'detraccion') - Number(b.tipo === 'detraccion'));
}

/* ==========================================================================
   VERIFICACIÓN
   --------------------------------------------------------------------------
   Se separa de la carga a propósito: así se puede comprobar un documento sin
   imprimirlo, que es lo que hace la pantalla antes de ofrecer el botón.
   ========================================================================== */
function verificar(
  doc: Omit<Documento, 'errores' | 'avisos'>,
  guardado?: { subtotal: number; igv: number; total: number }
): { errores: string[]; avisos: string[] } {
  const errores: string[] = [];
  const avisos: string[] = [];

  /* ---- Lo que impide emitir ---- */
  if (!doc.emisor.razonSocial || !doc.emisor.ruc) {
    errores.push('Faltan los datos de la empresa emisora. Complételos en Configuración → Parámetros.');
  }
  if (!doc.receptor.razonSocial) {
    errores.push('El documento no tiene cliente.');
  }
  if (doc.lineas.length === 0) {
    errores.push('El documento no tiene ninguna línea de producto.');
  }

  for (const l of doc.lineas) {
    if (!(l.cantidadTm > 0)) {
      errores.push(`La línea ${l.n} (${l.codigo}) no tiene cantidad.`);
    }
    if (l.precioTm < 0) {
      errores.push(`La línea ${l.n} (${l.codigo}) tiene un precio negativo.`);
    }
    // El importe se recalcula y se compara con el que va a imprimirse.
    const esperado = redondear(l.cantidadTm * l.precioTm * (1 - l.descuentoPct / 100));
    if (Math.abs(esperado - l.importe) > TOLERANCIA) {
      errores.push(
        `La línea ${l.n} no cuadra: ${l.cantidadTm} TM × ${l.precioTm} con ${l.descuentoPct} % de descuento ` +
          `da ${esperado}, pero figura ${l.importe}.`
      );
    }
  }

  /* ---- Los totales, recalculados desde cero ---- */
  const sumaLineas = redondear(doc.lineas.reduce((s, l) => s + l.importe, 0));
  if (Math.abs(sumaLineas - doc.totales.subtotal) > TOLERANCIA) {
    errores.push(
      `El subtotal no cuadra con las líneas: suman ${sumaLineas} y figura ${doc.totales.subtotal}.`
    );
  }

  const totalEsperado = redondear(doc.totales.subtotal + doc.totales.igv);
  if (Math.abs(totalEsperado - doc.totales.total) > TOLERANCIA) {
    errores.push(
      `El total no cuadra: ${doc.totales.subtotal} + ${doc.totales.igv} da ${totalEsperado}, ` +
        `pero figura ${doc.totales.total}.`
    );
  }

  /*
   * Y contra lo GUARDADO en la base, cuando el documento tiene sus totales
   * escritos. Esta es la comprobación que de verdad importa: detecta que la
   * factura diga una cosa y la contabilidad otra.
   */
  if (guardado) {
    if (Math.abs(guardado.subtotal - doc.totales.subtotal) > TOLERANCIA) {
      errores.push(
        `El subtotal guardado (${guardado.subtotal}) no coincide con el de las líneas (${doc.totales.subtotal}).`
      );
    }
    if (Math.abs(guardado.total - doc.totales.total) > TOLERANCIA) {
      errores.push(
        `El total guardado (${guardado.total}) no coincide con el calculado (${doc.totales.total}).`
      );
    }
  }

  /* ---- Lo que hay que mirar, pero no impide emitir ---- */
  if (!doc.receptor.identificacion || doc.receptor.identificacion === '—') {
    avisos.push(
      `El cliente no tiene ${doc.receptor.etiquetaIdentificacion} registrado. Un comprobante sin ` +
        'identificación fiscal del comprador puede ser observado.'
    );
  }

  if (doc.tipo === 'factura' && doc.receptor.pais === 'Perú' && !esRucPeruano(doc.receptor.identificacion)) {
    avisos.push(
      'Factura a un cliente peruano sin RUC válido de 11 dígitos. Si es consumidor final, ' +
        'corresponde emitir boleta.'
    );
  }

  /*
   * La exportación de bienes no grava IGV en Perú. Si una factura a un cliente
   * del extranjero lleva impuesto, o está mal calculada o está mal clasificada;
   * en ambos casos alguien va a pagar de más.
   */
  const esExportacion = doc.receptor.pais !== 'Perú' && doc.receptor.pais !== '—';
  if (esExportacion && doc.totales.igv > TOLERANCIA) {
    avisos.push(
      `Documento de exportación (${doc.receptor.pais}) con IGV de ${doc.totales.igv}. ` +
        'La exportación de bienes no grava IGV: revise la clasificación de la operación.'
    );
  }

  if (doc.tipo === 'boleta' && doc.numero.toUpperCase().startsWith('F')) {
    avisos.push(
      `El correlativo ${doc.numero} usa serie de factura (F) en una boleta. Las boletas van con serie B.`
    );
  }

  /*
   * Ni el contacto ni las cuentas bloquean: se pidió así. Pero conviene
   * decirlo, porque una cotización sin correo del destinatario se queda sin
   * enviar y una sin cuenta obliga al cliente a llamar para preguntar dónde
   * paga. Son avisos, no errores.
   */
  if (!doc.contacto) {
    avisos.push(
      'El documento no indica a qué persona del cliente va dirigido. No impide emitirlo, pero ' +
        'quien lo reciba no sabrá para quién es.'
    );
  } else if (!doc.contacto.email && !doc.contacto.telefono) {
    avisos.push(
      `El contacto ${doc.contacto.nombre} no tiene ni correo ni teléfono registrados.`
    );
  }

  if (doc.tipo !== 'boleta' && doc.cuentas.length === 0) {
    avisos.push(
      'El documento no lleva ninguna cuenta de cobro: el cliente no sabrá dónde pagar.'
    );
  }

  if (doc.receptor.pais === 'Perú' && !doc.cuentas.some((c) => c.tipo === 'detraccion')) {
    avisos.push(
      'Operación nacional sin cuenta de detracción. Si la venta está sujeta al régimen SPOT, ' +
        'el comprador necesita ese número para depositar la detracción.'
    );
  }

  if (doc.totales.descuento > 0 && doc.totales.subtotal > 0) {
    const pct = (doc.totales.descuento / (doc.totales.subtotal + doc.totales.descuento)) * 100;
    if (pct > 20) {
      avisos.push(`El descuento total es del ${pct.toFixed(1)} %, por encima de lo habitual.`);
    }
  }

  return { errores, avisos };
}

/* ==========================================================================
   CARGA DE CADA DOCUMENTO
   ========================================================================== */

async function cargarCotizacion(id: number): Promise<Documento> {
  const supabase = await crearClienteServidor();
  const [emisor, { data: cot }, { data: lineas }, { data: parametros }, { data: cuentasCot }] =
    await Promise.all([
    cargarEmisor('planta'),
    supabase
      .from('cotizaciones')
      .select('*, clientes(razon_social, ruc_tax_id, etiqueta_tax_id, direccion, pais, contacto, email), vendedores(nombre), destinos(puerto, pais), listas_precio(nombre, incoterm)')
      .eq('id', id)
      .single(),
    supabase
      .from('cotizacion_lineas')
      //  «*»: con la 096 trae los sacos alternativos y la cotización los imprime como la proforma.
      .select(`*, ${CAMPOS_PRODUCTO}`)
      .eq('cotizacion_id', id)
      .order('orden'),
    supabase.from('parametros').select('clave, valor').eq('clave', 'igv_porcentaje'),
    supabase
      .from('cotizacion_cuentas')
      .select('cuentas_bancarias(banco, tipo, moneda, numero, cci, swift, titular, direccion_banco)')
      .eq('cotizacion_id', id),
  ]);

  if (!cot) throw new Error('La cotización no existe.');

  //  085 · Razón social, dirección e identificación: las fijadas al emitir la cotización.
  const cliente = clienteDelDocumento(cot, uno<Record<string, unknown>>(cot.clientes));
  const moneda = cot.moneda as 'USD' | 'PEN';
  const igvPct = Number(parametros?.[0]?.valor ?? 18);

  const filas: LineaDocumento[] = (lineas ?? []).map((l, i) => construirLinea(l, i + 1));

  const subtotal = redondear(filas.reduce((s, l) => s + l.importe, 0));
  const bruto = redondear((lineas ?? []).reduce((s, l) => s + Number(l.cantidad_tm) * Number(l.precio_tm), 0));

  /*
   * La cotización no grava: es una oferta, no una operación. Se muestra el
   * IGV que se aplicaría para que el cliente sepa a qué atenerse, salvo en
   * exportación, donde no hay.
   */
  const esExportacion = esVentaAlExterior(uno<Record<string, unknown>>(cot.destinos)?.pais, cliente?.pais);
  const igv = esExportacion ? 0 : redondear(subtotal * (igvPct / 100));

  const validez = Number(cot.validez_dias ?? 15);
  /* La fecha de vencimiento es la que guarda la base (`vence_el`), la misma que
     usan la ficha y el aviso de Aprobar. Antes se sumaban milisegundos a la
     medianoche UTC y, leída en Lima, salía un día antes. */
  const vence = String(cot.vence_el ?? desplazarDias(String(cot.fecha).slice(0, 10), validez)).slice(0, 10);

  const base: Omit<Documento, 'errores' | 'avisos'> = {
    tipo: 'cotizacion',
    titulo: 'COTIZACIÓN',
    numero: String(cot.numero),
    sello: cot.estado === 'rechazada' ? 'RECHAZADA' : cot.estado === 'borrador' ? 'BORRADOR' : null,
    emisor,
    receptor: {
      razonSocial: String(cliente?.razon_social ?? ''),
      direccion: String(cliente?.direccion ?? ''),
      identificacion: String(cliente?.ruc_tax_id ?? '—'),
      // La etiqueta la manda el cliente: en China el identificador se llama
      // USCI y en Estados Unidos EIN. «Tax ID» para todo es lo que pone un
      // sistema que no sabe a dónde exporta.
      etiquetaIdentificacion: String(cliente?.etiqueta_tax_id ?? (esExportacion ? 'TAX ID' : 'RUC')),
      pais: String(cliente?.pais ?? '—'),
      contacto: String(cliente?.contacto ?? ''),
      email: String(cliente?.email ?? ''),
    },
    datos: [
      { etiqueta: 'Fecha', valor: fechaCorta(cot.fecha as string) },
      { etiqueta: 'Validez', valor: `${validez} días · hasta ${fechaCorta(vence)}` },
      { etiqueta: 'Incoterm', valor: String(cot.incoterm ?? '—') },
      { etiqueta: 'Destino', valor: String(uno<Record<string, unknown>>(cot.destinos)?.puerto ?? 'Por definir') },
      // Sin vendedor: un guion (en un documento para el cliente, «Sin vendedor» se lee raro).
      { etiqueta: 'Vendedor', valor: String(uno<Record<string, unknown>>(cot.vendedores)?.nombre ?? '—') },
      { etiqueta: 'Moneda', valor: `${moneda}${moneda === 'USD' ? ` · TC ${Number(cot.tipo_cambio).toFixed(3)}` : ''}` },
    ],
    lineas: filas,
    totales: { subtotal, descuento: redondear(bruto - subtotal), igv, igvPct: esExportacion ? 0 : igvPct, total: redondear(subtotal + igv) },
    moneda,
    contacto: contactoDe(cot),
    cuentas: cuentasDe(cuentasCot),
    // La cotización no es un contrato de venta: se dibuja con el formato
    // local aunque el cliente sea extranjero.
    exportacion: null,
    notas: [
      `Esta cotización es una oferta y tiene una validez de ${validez} días desde su emisión.`,
      'Los precios están sujetos a disponibilidad al momento de confirmar el pedido.',
      esExportacion
        ? 'Operación de exportación: no grava IGV según la legislación peruana.'
        : `Los precios no incluyen IGV (${igvPct} %), que se detalla por separado.`,
      'Este documento no constituye compromiso de entrega hasta su conversión en pedido.',
    ],
    observaciones: (cot.observaciones as string) ?? null,
  };

  return { ...base, ...verificar(base) };
}

async function cargarProforma(id: number): Promise<Documento> {
  const supabase = await crearClienteServidor();
  const [emisor, expo, { data: ped }, { data: lineas }, { data: parametros }, { data: cuentasPed }] =
    await Promise.all([
    cargarEmisor('planta'),
    cargarParametrosExportacion(),
    supabase
      .from('pedidos')
      .select('*, clientes(razon_social, ruc_tax_id, etiqueta_tax_id, direccion, pais, contacto, email), vendedores(nombre), destinos(puerto, pais)')
      .eq('id', id)
      .single(),
    supabase
      .from('pedido_lineas')
      .select(`cantidad_tm, precio_tm, descuento_pct, orden, sacos_alternativos_kg, ${CAMPOS_PRODUCTO}`)
      .eq('pedido_id', id)
      .order('orden'),
    supabase.from('parametros').select('clave, valor').eq('clave', 'igv_porcentaje'),
    supabase
      .from('pedido_cuentas')
      .select('cuentas_bancarias(banco, tipo, moneda, numero, cci, swift, titular, direccion_banco)')
      .eq('pedido_id', id),
  ]);

  if (!ped) throw new Error('El pedido no existe.');

  //  085 · Las que el pedido heredó de su cotización (o fijó al crearse, si fue directo).
  const cliente = clienteDelDocumento(ped, uno<Record<string, unknown>>(ped.clientes));
  const destino = uno<Record<string, unknown>>(ped.destinos);
  const moneda = ped.moneda as 'USD' | 'PEN';
  const igvPct = Number(parametros?.[0]?.valor ?? 18);
  const esExportacion = esVentaAlExterior(destino?.pais, cliente?.pais);

  const filas: LineaDocumento[] = (lineas ?? []).map((l, i) => construirLinea(l, i + 1));

  /*
   * 083 · Quién firma (quien aprobó la cotización; si no subió firma, Gerencia)
   * y cuántos contenedores ya tiene armados el pedido. Solo hace falta en
   * exportación.
   */
  const [firmante, { count: armados }] = esExportacion
    ? await Promise.all([
        resolverFirmante(supabase, ped),
        supabase.from('v_pedido_contenedores').select('pedido_id', { count: 'exact', head: true }).eq('pedido_id', id),
      ])
    : [null, { count: 0 }];

  /*
   * 083 · Lo que el pedido no trae se completa como lo hacía la 041 con los
   * pedidos de antes: los pedidos nuevos nacen sin tolerancia, sin mes de
   * embarque y sin contenedores (no hay pantalla que los pida), y la proforma
   * salía sin esas líneas. Ahora:
   *  · tolerancia → la de Configuración (proforma_tolerancia_pct, 10 %);
   *  · mes de embarque → el de la fecha tentativa de despacho o, si no, el de
   *    la fecha comprometida;
   *  · contenedores → los ya armados en packing; si aún no hay, se estiman por
   *    PESO, a 27 TM por contenedor con 2 % de holgura. Para SM26-623:
   *    108 TM = 4 contenedores, los mismos de la proforma del modelo. Antes
   *    se estimaban por sacos (filas × sacos por fila = 1 342) y 27 TM en
   *    sacos de 20 kg (1 350 sacos) salían 02 FCL (Isaac, SM26-393, 25/11).
   */
  const tmPedido = filas.reduce((s, l) => s + l.cantidadTm, 0);
  const contenedores = Number(ped.contenedores ?? 0) > 0
    ? Number(ped.contenedores)
    : (armados ?? 0) > 0
      ? Number(armados)
      : tmPedido > 0 ? Math.ceil(tmPedido / (TM_POR_CONTENEDOR * HOLGURA_CONTENEDOR)) : 0;
  const tolerancia = ped.tolerancia_pct != null ? Number(ped.tolerancia_pct) : Number(expo.get('proforma_tolerancia_pct') ?? 0);
  const mes = (ped.mes_embarque as string) ?? (ped.fecha_tentativa_despacho as string) ?? (ped.fecha_comprometida as string) ?? null;

  /*
   * 083 · El certificado de captura, según se negoció en la cotización. La
   * lista de Configuración trae los obligatorios; este se agrega (o se quita
   * si alguien lo dejó escrito allí) según la decisión del pedido.
   */
  const conCaptura = llevaCertificadoCaptura(ped.certificado_captura as boolean | null, destino?.pais as string);
  const documentosProforma = [
    ...listaDeParametro(expo.get('proforma_documentos')).filter((x) => !/CATCH\s+CERTIFICATE|CERTIFICADO\s+DE\s+CAPTURA/i.test(x)),
    ...(conCaptura ? ['CATCH CERTIFICATE'] : []),
  ];

  /* La fecha de la proforma, en Lima: «November 03, 2026». */
  const fechaLima = new Date(String(ped.creado_en)).toLocaleDateString('en-CA', { timeZone: HUSO_OPERACION });

  const subtotal = redondear(filas.reduce((s, l) => s + l.importe, 0));
  const bruto = redondear((lineas ?? []).reduce((s, l) => s + Number(l.cantidad_tm) * Number(l.precio_tm), 0));
  const igv = esExportacion ? 0 : redondear(subtotal * (igvPct / 100));

  const base: Omit<Documento, 'errores' | 'avisos'> = {
    tipo: 'proforma',
    titulo: esExportacion ? 'PROFORMA INVOICE' : 'PROFORMA',
    numero: String(ped.numero_proforma),
    sello: ped.ciclo === 'cancelado' ? 'CANCELADO' : ped.ciclo === 'borrador' ? 'BORRADOR' : null,
    emisor,
    receptor: {
      razonSocial: String(cliente?.razon_social ?? ''),
      direccion: String(cliente?.direccion ?? ''),
      identificacion: String(cliente?.ruc_tax_id ?? '—'),
      // La etiqueta la manda el cliente: en China el identificador se llama
      // USCI y en Estados Unidos EIN. «Tax ID» para todo es lo que pone un
      // sistema que no sabe a dónde exporta.
      etiquetaIdentificacion: String(cliente?.etiqueta_tax_id ?? (esExportacion ? 'TAX ID' : 'RUC')),
      pais: String(cliente?.pais ?? '—'),
      contacto: String(cliente?.contacto ?? ''),
      email: String(cliente?.email ?? ''),
    },
    datos: [
      { etiqueta: 'Fecha', valor: fechaCorta(ped.creado_en as string) },
      { etiqueta: 'Orden de compra', valor: String(ped.oc_cliente ?? '—') },
      { etiqueta: 'Incoterm', valor: String(ped.incoterm ?? '—') },
      { etiqueta: 'Destino', valor: String(uno<Record<string, unknown>>(ped.destinos)?.puerto ?? 'Por definir') },
      { etiqueta: 'Entrega comprometida', valor: fechaCorta(ped.fecha_comprometida as string) },
      { etiqueta: 'Condición de pago', valor: `${String(ped.condicion_pago ?? '—')} · ${Number(ped.dias_credito ?? 0)} días` },
      { etiqueta: 'Moneda', valor: `${moneda}${moneda === 'USD' ? ` · TC ${Number(ped.tipo_cambio).toFixed(3)}` : ''}` },
    ],
    lineas: filas,
    totales: { subtotal, descuento: redondear(bruto - subtotal), igv, igvPct: esExportacion ? 0 : igvPct, total: redondear(subtotal + igv) },
    moneda,
    contacto: contactoDe(ped),
    cuentas: cuentasDe(cuentasPed),

    /*
     * El bloque de exportación solo existe cuando la mercadería sale del país.
     * Una venta a un cliente peruano no lleva zona FAO ni puerto de descarga,
     * y ponérselos sería llenar el documento de campos vacíos.
     */
    exportacion: !esExportacion ? null : {
      fda: expo.get('empresa_fda') ?? '',
      ceu: expo.get('empresa_ceu') ?? '',
      telefono: expo.get('empresa_telefono') ?? '',
      fax: expo.get('empresa_fax') ?? '',
      web: expo.get('empresa_web') ?? '',

      paisOrigen: expo.get('pais_origen') ?? '',
      zonaPesca: expo.get('zona_pesca') ?? '',
      // El puerto del pedido manda sobre el de configuración: casi siempre es
      // Paita, pero «casi siempre» no es «siempre».
      puertoEmbarque: String(ped.puerto_embarque ?? expo.get('puerto_embarque') ?? ''),
      // 083 · En inglés, como el modelo: «VIGO, SPAIN» (el maestro dice «España»).
      puertoDescarga: puertoDestino(destino?.puerto, destino?.pais, 'en'),

      // El incoterm no significa nada suelto: CFR sin destino no dice hasta
      // dónde paga el flete el vendedor.
      incotermCompleto: [String(ped.incoterm ?? ''), puertoDestino(destino?.puerto, destino?.pais, 'en')]
                        .filter(Boolean).join(' ').toUpperCase(),
      // El tipo, como lo escribe Santa Mónica: «04 FCL REEFER 40' HC».
      contenedorTipo: String(ped.contenedor_tipo ?? '').trim() || "REEFER 40' HC",
      contenedores,
      toleranciaPct: tolerancia,
      mesEmbarque: mesEnIngles(mes),

      fechaTexto: fechaEnIngles(fechaLima),
      incoterm: String(ped.incoterm ?? '').toUpperCase(),
      certificadoCaptura: conCaptura,

      adelantoPct: Number(ped.pago_adelanto_pct ?? 0),

      documentos: documentosProforma,
      condiciones: listaDeParametro(expo.get('proforma_condiciones')),

      // Sin nombre no se imprime el bloque: mejor la raya sola que un cargo
      // suelto debajo de una firma que no se sabe de quién es.
      firmante: firmante?.nombre
        ? { nombre: firmante.nombre, cargo: firmante.cargo, firma: firmante.firma, motivo: firmante.motivo }
        : null,
    },

    notas: [
      'Documento proforma emitido para trámites de importación y apertura de crédito documentario.',
      esExportacion
        ? 'Operación de exportación: no grava IGV según la legislación peruana.'
        : `Incluye IGV del ${igvPct} %.`,
      'La mercadería viaja bajo el incoterm indicado. Los pesos son netos.',
      'Producto congelado. Conservar a -18 °C o menos.',
    ],
    observaciones: (ped.observaciones as string) ?? null,
  };

  return { ...base, ...verificar(base) };
}

async function cargarComprobante(id: number): Promise<Documento> {
  const supabase = await crearClienteServidor();
  const [emisor, { data: fac }, { data: lineas }] = await Promise.all([
    cargarEmisor('fiscal'),
    supabase
      .from('facturas')
      .select('*, clientes(razon_social, ruc_tax_id, etiqueta_tax_id, direccion, pais, contacto, email, dias_credito), pedidos(id, numero_proforma, incoterm, oc_cliente, contacto_nombre, contacto_cargo, contacto_telefono, contacto_email, destinos(puerto, pais))')
      .eq('id', id)
      .single(),
    supabase
      .from('factura_lineas')
      .select(`cantidad_tm, precio_tm, importe, ${CAMPOS_PRODUCTO}`)
      .eq('factura_id', id),
  ]);

  if (!fac) throw new Error('El comprobante no existe.');

  const cliente = uno<Record<string, unknown>>(fac.clientes);
  const pedido = uno<Record<string, unknown>>(fac.pedidos);
  const moneda = fac.moneda as 'USD' | 'PEN';

  /*
   * El contacto y las cuentas del comprobante son los del pedido que lo
   * originó: los mismos que viajaron de la cotización a la proforma. Una
   * factura que no dice dónde pagar obliga al cliente a llamar para
   * preguntarlo, y eso retrasa el cobro.
   */
  const { data: cuentasFac } = pedido?.id
    ? await supabase
        .from('pedido_cuentas')
        .select('cuentas_bancarias(banco, tipo, moneda, numero, cci, swift, titular, direccion_banco)')
        .eq('pedido_id', pedido.id)
    : { data: null };
  const esBoleta = fac.tipo_comprobante === 'boleta';
  const esExportacion = String(cliente?.pais ?? '') !== 'Perú';

  const filas: LineaDocumento[] = (lineas ?? []).map((l, i) => ({
    ...construirLinea(l, i + 1),
    // El importe se toma TAL COMO ESTÁ GUARDADO, no recalculado: es lo que se
    // contabilizó. Si no cuadra, la verificación lo dirá; corregirlo por
    // nuestra cuenta escondería el problema.
    importe: Number(l.importe),
  }));

  const subtotalGuardado = Number(fac.subtotal);
  const igvGuardado = Number(fac.igv);
  const totalGuardado = Number(fac.total);
  const igvPct = subtotalGuardado > 0 ? redondear((igvGuardado / subtotalGuardado) * 100) : 0;

  const base: Omit<Documento, 'errores' | 'avisos'> = {
    tipo: esBoleta ? 'boleta' : 'factura',
    titulo: esBoleta
      ? 'BOLETA DE VENTA ELECTRÓNICA'
      : esExportacion
      ? 'FACTURA DE EXPORTACIÓN'
      : 'FACTURA ELECTRÓNICA',
    numero: String(fac.numero),
    sello: fac.estado === 'anulada' ? 'ANULADA' : null,
    emisor,
    receptor: {
      razonSocial: String(cliente?.razon_social ?? ''),
      direccion: String(cliente?.direccion ?? ''),
      identificacion: String(cliente?.ruc_tax_id ?? '—'),
      etiquetaIdentificacion: esBoleta ? 'DNI' : esExportacion ? 'Tax ID' : 'RUC',
      pais: String(cliente?.pais ?? '—'),
      contacto: String(cliente?.contacto ?? ''),
      email: String(cliente?.email ?? ''),
    },
    datos: [
      { etiqueta: 'Fecha de emisión', valor: fechaCorta(fac.fecha_emision as string) },
      { etiqueta: 'Fecha de vencimiento', valor: fechaCorta(fac.fecha_vencimiento as string) },
      { etiqueta: 'Proforma', valor: String(pedido?.numero_proforma ?? '—') },
      { etiqueta: 'Orden de compra', valor: String(pedido?.oc_cliente ?? '—') },
      { etiqueta: 'Incoterm', valor: String(pedido?.incoterm ?? '—') },
      { etiqueta: 'Destino', valor: String(uno<Record<string, unknown>>(pedido?.destinos)?.puerto ?? '—') },
      { etiqueta: 'Condición', valor: `${Number(cliente?.dias_credito ?? 0)} días de crédito` },
      { etiqueta: 'Moneda', valor: `${moneda}${moneda === 'USD' ? ` · TC ${Number(fac.tipo_cambio).toFixed(3)}` : ''}` },
    ],
    lineas: filas,
    totales: {
      subtotal: subtotalGuardado,
      descuento: 0,
      igv: igvGuardado,
      igvPct,
      total: totalGuardado,
    },
    moneda,
    contacto: pedido ? contactoDe(pedido) : null,
    cuentas: cuentasDe(cuentasFac),
    // La factura de exportación es un comprobante fiscal, no un contrato: su
    // formato lo manda SUNAT, no el comprador.
    exportacion: null,
    notas: [
      esBoleta
        ? 'Representación impresa de la boleta de venta electrónica.'
        : 'Representación impresa de la factura electrónica.',
      esExportacion
        ? 'Operación de exportación de bienes. Inafecta al IGV.'
        : `Operación gravada con IGV del ${igvPct.toFixed(0)} %.`,
      'Producto congelado. Conservar a -18 °C o menos.',
      fac.estado === 'anulada'
        ? `Documento ANULADO el ${fechaCorta(fac.anulada_en as string)}. ${String(fac.motivo_anulacion ?? '')}`
        : 'Conserve este documento para cualquier reclamo.',
    ],
    observaciones: null,
  };

  return {
    ...base,
    ...verificar(base, { subtotal: subtotalGuardado, igv: igvGuardado, total: totalGuardado }),
  };
}

/* ==========================================================================
   PUNTO DE ENTRADA
   ========================================================================== */

/**
 * Arma el documento pedido, ya verificado.
 *
 * No lanza si la verificación falla: devuelve el documento con sus errores,
 * y quien lo pinta decide qué hacer. Así la pantalla puede avisar «esta
 * factura no cuadra» sin dejar de mostrar por qué.
 */
export async function cargarDocumento(tipo: TipoDocumento, id: number): Promise<Documento> {
  switch (tipo) {
    case 'cotizacion':
      return cargarCotizacion(id);
    case 'proforma':
      return cargarProforma(id);
    case 'factura':
    case 'boleta':
      return cargarComprobante(id);
    default:
      throw new Error(`Tipo de documento desconocido: ${tipo}`);
  }
}

/** Nombre del archivo que se descarga, sin extensión. */
export function nombreArchivo(doc: Documento): string {
  // Se quitan los acentos antes de armar el nombre: un archivo llamado
  // «FACTURA-DE-EXPORTACIÓN» viaja mal por correo y peor por FTP.
  const limpio = (t: string) =>
    t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-');
  return `${limpio(doc.titulo)}-${limpio(doc.numero)}`;
}
