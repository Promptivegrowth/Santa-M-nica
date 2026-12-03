'use client';
/**
 * ============================================================================
 *  FILA DESPLEGABLE · una fila de tabla con su detalle escondido debajo
 * ============================================================================
 *  Oliver (03/12): «solo aparezca la lista de los pedidos, pero tenga una
 *  flechita que cada pedido sea desplegable para ver el detalle». Lo mismo en
 *  Calidad: el producto se pulsa y debajo sale el detalle de la observación.
 *
 *  La fila y el detalle los arma la página (en el servidor); aquí solo se
 *  pone la flecha en la primera celda y se abre o cierra el detalle.
 * ============================================================================
 */
import { useState, type ReactNode } from 'react';
import { Icono } from '@/components/estructura/Icono';

export function FilaDesplegable({
  celdas,
  detalle,
  columnas,
  abierta = false,
  etiqueta,
  datosFila = {},
  datosDetalle = {},
}: {
  /** Las celdas de la fila, sin la de la flecha. */
  celdas: ReactNode;
  /** Lo que se ve al desplegar; ocupa la fila entera. */
  detalle: ReactNode;
  /** Cuántas columnas tiene la tabla contando la de la flecha. */
  columnas: number;
  abierta?: boolean;
  /** Para lectores de pantalla y el título de la flecha: «Ver los productos de SM26-395». */
  etiqueta: string;
  datosFila?: Record<`data-${string}`, string | number>;
  datosDetalle?: Record<`data-${string}`, string | number>;
}) {
  const [abierto, setAbierto] = useState(abierta);
  /* «Desplegar todos» / «Plegar todos» cambian `abierta` sin desmontar la
     fila: se sigue al cambio (sin esto, la fila se quedaba como estaba). */
  const [previa, setPrevia] = useState(abierta);
  if (previa !== abierta) {
    setPrevia(abierta);
    setAbierto(abierta);
  }
  return (
    <>
      <tr {...datosFila} data-abierta={abierto ? 'si' : 'no'}>
        <td className="celda-desplegar">
          <button type="button" className="boton-desplegar" aria-expanded={abierto}
                  aria-label={etiqueta} title={etiqueta} onClick={() => setAbierto((a) => !a)}>
            <Icono nombre="expandir" tamano={14} />
          </button>
        </td>
        {celdas}
      </tr>
      {abierto && (
        <tr className="fila-detalle-proforma" {...datosDetalle}>
          <td colSpan={columnas}>{detalle}</td>
        </tr>
      )}
    </>
  );
}
