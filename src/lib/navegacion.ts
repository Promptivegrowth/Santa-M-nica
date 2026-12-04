/**
 * ============================================================================
 *  MAPA DE NAVEGACIÓN DEL ERP
 * ============================================================================
 *  Un solo lugar define el menú completo. Cada entrada declara qué roles la
 *  pueden ver; la barra lateral simplemente filtra por el rol del usuario.
 *
 *  Ojo: esto es comodidad visual, NO seguridad. La seguridad de verdad está en
 *  las políticas de PostgreSQL. Aquí solo evitamos mostrarle a alguien enlaces
 *  que de todos modos no podría usar.
 * ============================================================================
 */

export type Rol =
  | 'gerencia' | 'operaciones' | 'comercial'
  | 'comex' | 'almacen' | 'calidad' | 'consulta';

export type Entrada = {
  titulo: string;
  ruta: string;
  /**
   * Icono PROPIO de esta entrada. No se comparte con el grupo: un icono
   * repetido seis veces seguidas no informa nada y solo añade ruido visual.
   * El objetivo es que se reconozca la pantalla por su forma antes de leerla.
   */
  icono: string;
  /** Descripción corta que se muestra como ayuda contextual. */
  ayuda?: string;
  roles: Rol[] | 'todos';
  /**
   * Además del rol, un permiso PERSONAL. Objetivos mensuales lo ven Marco y
   * Oliver —dos personas, no dos roles—: otro gerente no lo tendría.
   */
  permiso?: 've_objetivos';
  /**
   * Módulo que se puede apagar desde Configuración sin borrar nada
   * (observaciones de octubre, punto 16). Apagado, la entrada no aparece.
   */
  modulo?: 'objetivos';
};

export type Grupo = {
  grupo: string;
  entradas: Entrada[];
};

const TODOS = 'todos' as const;

/*
 * LA ORGANIZACIÓN DEL MENÚ · documento de mejoras, punto 12
 *
 *   «Organizar el sistema en: Ventas (incluye Clientes), Stock/Inventarios,
 *    Producción, Logística y Contable/Finanzas. Trazabilidad, Reportes y
 *    Configuración permanecen como herramientas transversales.»
 *
 * Y donde el cuadro resumen del documento ubica cada pantalla:
 *   · Rentabilidad → Ventas («Ventas → Rentabilidad para visualización del
 *     margen»). El ingreso de costos queda en Contable/Finanzas.
 *   · Tiempos del flujo → Logística («Logística → Tiempos de Flujo»: Fill
 *     Rate, OTIF y alertas por demora).
 *
 * Solo cambia el menú: las direcciones de cada pantalla son las mismas, para
 * no romper enlaces guardados, favoritos ni avisos ya enviados.
 */
export const NAVEGACION: Grupo[] = [
  {
    grupo: 'Panel',
    entradas: [
      { titulo: 'Control Tower', ruta: '/panel',   icono: 'panel',  ayuda: 'Los indicadores del día', roles: TODOS },
      { titulo: 'Alertas',       ruta: '/alertas', icono: 'alerta', ayuda: 'Lo que necesita atención', roles: TODOS },
      /* Solo para quien tenga el permiso personal (060): hoy, Marco y Oliver. */
      { titulo: 'Objetivos mensuales', ruta: '/objetivos', icono: 'bandera', ayuda: 'Los compromisos del mes y del año, con su semáforo', roles: TODOS, permiso: 've_objetivos', modulo: 'objetivos' },
    ],
  },
  {
    grupo: 'Ventas',
    entradas: [
      /* Se llamaba «Resumen de ventas»; Oliver pidió «Resumen de despachos» (oct. 2026, punto 1). */
      { titulo: 'Resumen de despachos', ruta: '/ventas/resumen',      icono: 'objetivo',       ayuda: 'Contenedores planificados contra despachados', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'consulta'] },
      { titulo: 'Clientes',           ruta: '/ventas/clientes',       icono: 'clientes',       ayuda: 'Cartera, crédito e historial', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'consulta'] },
      { titulo: 'Cotizaciones',       ruta: '/ventas/cotizaciones',   icono: 'cotizacion',     ayuda: 'Precios ofrecidos al cliente', roles: ['gerencia', 'operaciones', 'comercial', 'consulta'] },
      { titulo: 'Pedidos',            ruta: '/ventas/pedidos',        icono: 'pedido',         ayuda: 'Las proformas y su avance', roles: TODOS },
      { titulo: 'Control de pedidos', ruta: '/ventas/control',        icono: 'control',        ayuda: 'Los que están en riesgo', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'consulta'] },
      { titulo: 'Disponibilidad',     ruta: '/ventas/disponibilidad', icono: 'disponibilidad', ayuda: 'Cuánto se puede vender de verdad', roles: TODOS },
      { titulo: 'Productos',          ruta: '/ventas/productos',      icono: 'productos',      ayuda: 'El maestro de lo que se vende', roles: TODOS },
      /* Isaac 03/12: agregar, inactivar y eliminar puertos de destino (106). */
      { titulo: 'Destinos',           ruta: '/ventas/destinos',       icono: 'bandera',        ayuda: 'Los puertos de destino: agregar, inactivar o eliminar', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'consulta'] },
      { titulo: 'Rentabilidad',       ruta: '/finanzas/rentabilidad', icono: 'rentabilidad', ayuda: 'Margen por pedido y cliente', roles: ['gerencia', 'operaciones', 'comercial'] },
    ],
  },
  {
    grupo: 'Stock / Inventarios',
    entradas: [
      { titulo: 'Existencias',           ruta: '/almacenes/existencias',   icono: 'existencias',   ayuda: 'Físico, reservado y disponible', roles: TODOS },
      { titulo: 'Alertas de stock',      ruta: '/almacenes/alertas',       icono: 'reloj',         ayuda: 'Por vencer, observado y solo mercado nacional', roles: TODOS },
      { titulo: 'Anticuamiento',         ruta: '/almacenes/anticuamiento', icono: 'anticuamiento', ayuda: 'Producto que lleva mucho tiempo', roles: TODOS },
      { titulo: 'Calidad',               ruta: '/almacenes/calidad',       icono: 'calidad',       ayuda: 'Producto observado y liberado', roles: TODOS },
      { titulo: 'Reservas',              ruta: '/almacenes/reservas',      icono: 'reservas',       ayuda: 'Qué stock está apartado y por qué', roles: TODOS },
      { titulo: 'Movimientos del día',   ruta: '/almacenes/movimientos',   icono: 'movimientos',   ayuda: 'El parte diario: qué entró y qué salió', roles: TODOS },
      { titulo: 'Kardex',                ruta: '/almacenes/kardex',        icono: 'kardex',        ayuda: 'El diario del almacén', roles: TODOS },
      /* 069: ajustes que suman o restan, mermas y muestras (antes no había dónde registrarlos). */
      { titulo: 'Ajustes de stock',      ruta: '/almacenes/ajustes',       icono: 'ajustes',       ayuda: 'Ajustes, mermas y muestras', roles: ['gerencia', 'operaciones', 'almacen', 'calidad', 'consulta'] },
      { titulo: 'Ingresos',              ruta: '/almacenes/ingresos',      icono: 'ingresos',      ayuda: 'Lo que entró a cámara', roles: ['gerencia', 'operaciones', 'almacen', 'consulta'] },
      { titulo: 'Traslados',             ruta: '/almacenes/traslados',     icono: 'traslados',     ayuda: 'Movimientos entre bodegas', roles: ['gerencia', 'operaciones', 'almacen', 'comex', 'consulta'] },
      { titulo: 'Inventario valorizado', ruta: '/almacenes/valorizado',    icono: 'valorizado',    ayuda: 'Cuánto vale lo que hay', roles: ['gerencia', 'operaciones', 'comercial'] },
    ],
  },
  {
    /*
     * Módulo nuevo (documento de mejoras, puntos 5 y 12): lo que falta
     * producir para completar los pedidos, que es el backorder visto desde la
     * planta. Almacén lo ve porque es quien recibe lo producido.
     */
    grupo: 'Producción',
    entradas: [
      { titulo: 'Necesidades de producción', ruta: '/produccion', icono: 'necesidades', ayuda: 'Lo que falta producir para completar los pedidos', roles: ['gerencia', 'operaciones', 'comercial', 'almacen', 'consulta'] },
      /* El «Avance de plan» de Marco (063). Mismo permiso personal que Objetivos: Marco y Oliver. */
      { titulo: 'Cierre semanal', ruta: '/produccion/cierre', icono: 'cierre', ayuda: 'Avance del plan del mes: MP, producción y ventas', roles: TODOS, permiso: 've_objetivos' },
    ],
  },
  {
    grupo: 'Logística',
    entradas: [
      /*
       * COMERCIAL entra aquí, y no por comodidad: se pidió que sea Comercial
       * quien deje el peso máximo que admite el contenedor y la nota para
       * Almacén, y el sitio acordado es esta pantalla. Sin acceso, la persona
       * que tiene el dato no podría escribirlo.
       */
      { titulo: 'Planificador',     ruta: '/logistica/planificador', icono: 'planificador', ayuda: 'Calendario de embarques', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'almacen', 'consulta'] },
      { titulo: 'Tiempos del flujo',  ruta: '/ventas/tiempos',        icono: 'cronometro',   ayuda: 'Cuánto tarda cada paso, de la oferta al cobro', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'consulta'] },
      /*
       * COMERCIAL entra también (084, «Observaciones ERP 4», punto 08): la
       * etiqueta del embarque la sube Comercial, y la programación es la lista
       * que todos miran. Solo ve y adjunta: programar y editar siguen siendo
       * de Gerencia, Operaciones, Comercio Exterior y Almacén.
       */
      { titulo: 'Embarques',        ruta: '/logistica/embarques',    icono: 'embarques',    ayuda: 'Programación de salidas', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'almacen', 'consulta'] },
      { titulo: 'Packing y estiba', ruta: '/logistica/packing',      icono: 'packing',      ayuda: 'La carga del contenedor', roles: ['gerencia', 'operaciones', 'comex', 'almacen', 'consulta'] },
      { titulo: 'Despachos',        ruta: '/logistica/despachos',    icono: 'despachos',    ayuda: 'Lo que ya salió', roles: TODOS },
      { titulo: 'Flota',            ruta: '/logistica/flota',        icono: 'flota',        ayuda: 'Vehículos, conductores y sus documentos', roles: ['gerencia', 'operaciones', 'comex', 'almacen', 'consulta'] },
    ],
  },
  {
    /*
     * Portal de clientes (COT-2026-11-253): los reclamos que registran los
     * clientes en el portal llegan aquí. Clasifican, investigan y cierran con
     * PDF Calidad y Gerencia; Comercial, Comercio Exterior y Operaciones los
     * consultan porque atienden al cliente.
     */
    grupo: 'Calidad y reclamos',
    entradas: [
      { titulo: 'Bandeja de reclamos',     ruta: '/calidad/reclamos',      icono: 'reclamo',     ayuda: 'Reclamos del portal: clasificación, plazo y respuesta', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'calidad'] },
      { titulo: 'Indicadores de reclamos', ruta: '/calidad/indicadores',   icono: 'indicadores', ayuda: 'Por motivo, cliente y tiempo de cierre', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'calidad'] },
      { titulo: 'Portal y reclamos',       ruta: '/calidad/configuracion', icono: 'portal',      ayuda: 'Motivos, plazos, hitos, plantillas y cuenta de seguimiento', roles: ['gerencia', 'calidad'] },
    ],
  },
  {
    grupo: 'Contable / Finanzas',
    entradas: [
      /*
       * Operaciones emite comprobantes (desde el pedido), registra cobros y
       * anula: tiene que poder llegar a las dos pantallas (070). El reporte de
       * Cuentas por cobrar lo baja quien ve esta pantalla (api/reportes).
       */
      { titulo: 'Facturación',        ruta: '/finanzas/facturas',     icono: 'facturas',     ayuda: 'Comprobantes emitidos', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'consulta'] },
      { titulo: 'Cuentas por cobrar', ruta: '/finanzas/cobrar',       icono: 'cobrar',       ayuda: 'Quién debe y desde cuándo', roles: ['gerencia', 'operaciones', 'comercial', 'consulta'] },
      { titulo: 'Costos de producción', ruta: '/finanzas/costos',    icono: 'costo',   ayuda: 'Materia prima, conversión y variable, mes a mes', roles: ['gerencia', 'operaciones', 'comercial'] },
    ],
  },
  {
    /* Transversales: sirven a todos los módulos, no pertenecen a ninguno. */
    grupo: 'Herramientas',
    entradas: [
      { titulo: 'Buscador universal', ruta: '/trazabilidad',           icono: 'trazabilidad', ayuda: 'Busque cualquier código del negocio', roles: TODOS },
      { titulo: 'Retiro sanitario',   ruta: '/trazabilidad/retiro',    icono: 'retiro',       ayuda: 'Alcance de un lote observado', roles: ['gerencia', 'operaciones', 'calidad', 'comex'] },
      { titulo: 'Auditoría',          ruta: '/trazabilidad/auditoria', icono: 'auditoria',    ayuda: 'Quién cambió qué y cuándo', roles: ['gerencia', 'operaciones'] },
      { titulo: 'Correos enviados', ruta: '/correos', icono: 'correo', ayuda: 'Accesos, proformas y avisos de reclamos que salieron', roles: ['gerencia', 'operaciones', 'comercial', 'comex', 'calidad'] },
      { titulo: 'Reportes',      ruta: '/reportes',      icono: 'reportes',      ayuda: 'Exportar a Excel o PDF con la marca', roles: TODOS },
      { titulo: 'Configuración', ruta: '/configuracion', icono: 'configuracion', ayuda: 'Parámetros, maestros y reglas', roles: ['gerencia', 'operaciones'] },
    ],
  },
];

/** Filtra el menú según el rol del usuario conectado y sus permisos personales. */
export function navegacionPara(
  rol: Rol,
  permisos: { ve_objetivos?: boolean } = {},
  /** Los módulos apagados en Configuración. Si no se dice, se muestran. */
  modulos: { objetivos?: boolean } = {}
): Grupo[] {
  return NAVEGACION
    .map((g) => ({
      ...g,
      entradas: g.entradas.filter(
        (e) => (e.roles === 'todos' || (e.roles as Rol[]).includes(rol))
          && (!e.permiso || permisos[e.permiso] === true)
          && (!e.modulo || modulos[e.modulo] !== false)
      ),
    }))
    .filter((g) => g.entradas.length > 0);
}

/** Nombre legible de cada rol, para mostrarlo en pantalla. */
export const NOMBRE_ROL: Record<Rol, string> = {
  gerencia: 'Gerencia',
  operaciones: 'Operaciones',
  comercial: 'Comercial',
  comex: 'Comercio Exterior',
  almacen: 'Almacén',
  calidad: 'Calidad',
  consulta: 'Consulta',
};

/** ¿Este rol puede ver costos y márgenes? */
export function veCostos(rol: Rol): boolean {
  return ['gerencia', 'operaciones', 'comercial'].includes(rol);
}

/** ¿Este rol puede crear cotizaciones y pedidos? */
export function puedeVender(rol: Rol): boolean {
  return ['gerencia', 'operaciones', 'comercial', 'comex'].includes(rol);
}

/**
 * ¿Puede este rol abrir esta ruta?
 * Se usa en el proxy para cortar el acceso ANTES de renderizar nada, en lugar
 * de dejar que la pantalla se empiece a dibujar y luego rebote. Así el usuario
 * no ve un esqueleto que desaparece, y la respuesta es una redirección real.
 */
export function rolPuedeVerRuta(rol: Rol, ruta: string): boolean {
  // Se busca la entrada más específica que coincida con la ruta pedida
  let mejor: Entrada | null = null;
  for (const g of NAVEGACION) {
    for (const e of g.entradas) {
      const coincide = ruta === e.ruta || ruta.startsWith(e.ruta + '/');
      if (coincide && (!mejor || e.ruta.length > mejor.ruta.length)) {
        mejor = e;
      }
    }
  }
  // Si la ruta no está en el menú (por ejemplo, un formulario de alta), se
  // permite: la propia pantalla y las políticas de la base la protegen.
  if (!mejor) return true;
  return mejor.roles === 'todos' || (mejor.roles as Rol[]).includes(rol);
}
