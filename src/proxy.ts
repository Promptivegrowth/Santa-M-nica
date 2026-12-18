/**
 * ============================================================================
 *  PROXY DE AUTENTICACIÓN
 * ============================================================================
 *  Corre ANTES de cada petición y hace dos cosas:
 *
 *   1. Refresca la sesión de Supabase (los tokens caducan; si no se renuevan,
 *      el usuario se desconectaría solo a mitad de una jornada de trabajo).
 *
 *   2. Protege las rutas: si alguien intenta entrar a una pantalla del ERP sin
 *      haber iniciado sesión, lo manda al login.
 *
 *  NOTA DE NEXT 16: lo que antes se llamaba "middleware" ahora se llama
 *  "proxy", y la función exportada debe llamarse `proxy`. El runtime es
 *  Node.js y no es configurable.
 * ============================================================================
 */
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { rolPuedeVerRuta, type Rol } from '@/lib/navegacion';

/** Rutas que se pueden visitar sin haber iniciado sesión. */
const RUTAS_PUBLICAS = ['/login', '/auth'];

/*
 * ----------------------------------------------------------------------------
 *  DOS DIRECCIONES, UNA APLICACIÓN (portal de clientes, COT-2026-11-253 · M8)
 * ----------------------------------------------------------------------------
 *   clientes.santamonicafishing.com → SOLO el portal (/portal…). Cualquier
 *       dirección del ERP escrita a mano se rechaza y vuelve al portal.
 *   erp.santamonicafishing.com      → SOLO el ERP. /portal no se abre ahí.
 *   Otra dirección (la de Vercel, localhost) → las dos, para pruebas.
 *
 *  Las cookies de sesión de cada una son «host-only» (sin dominio), así que
 *  la del portal no viaja al ERP ni al revés. El portal no usa la sesión de
 *  Supabase: su puerta es la cookie opaca sm_portal (ver lib/portal).
 */
const HOST_PORTAL = (process.env.PORTAL_HOST ?? 'clientes.santamonicafishing.com').toLowerCase();
const HOST_ERP = (process.env.ERP_HOST ?? 'erp.santamonicafishing.com').toLowerCase();

function esRutaPortal(ruta: string) {
  return ruta === '/portal' || ruta.startsWith('/portal/');
}

/*
 * ----------------------------------------------------------------------------
 *  SERVICIO SUSPENDIDO (18/12/2026)
 * ----------------------------------------------------------------------------
 *  Mientras esté en `true`, NADIE entra: ni al ERP (cualquier rol) ni al
 *  portal de clientes. Toda petición recibe el panel «Servicio suspendido»
 *  (con el logo y nada más) antes de tocar la sesión o la base de datos.
 *
 *  A quien tenía la sesión abierta se le borran las cookies de sesión (las
 *  de Supabase y la del portal), así que queda fuera y, al reactivar, tendrá
 *  que volver a entrar con su usuario y contraseña.
 *
 *  No se borra ni se cambia ningún dato: es solo la puerta cerrada.
 *
 *  PARA REACTIVAR: poner `false` aquí y subir el cambio. Nada más.
 *  En desarrollo se puede saltar con SERVICIO_SUSPENDIDO=no en .env.local.
 */
const SERVICIO_SUSPENDIDO = true;

const PAGINA_SUSPENDIDO = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Servicio suspendido</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: #f1f5f9; color: #0f172a; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 400px; margin: 16px; padding: 44px 32px; background: #fff; border-radius: 12px;
         box-shadow: 0 1px 3px rgba(15, 23, 42, .12); text-align: center; }
  img { max-width: 170px; max-height: 90px; margin-bottom: 24px; }
  h1 { font-size: 22px; font-weight: 600; margin: 0; }
</style>
</head>
<body>
<main>
  <img src="/logo.png" alt="Santa Mónica">
  <h1>Servicio suspendido</h1>
</main>
</body>
</html>`;

function respuestaSuspendido(request: NextRequest) {
  const respuesta = new NextResponse(PAGINA_SUSPENDIDO, {
    status: 503,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' },
  });
  for (const { name } of request.cookies.getAll()) {
    if (name.startsWith('sb-') || name.startsWith('sm_portal')) {
      respuesta.cookies.delete(name);
    }
  }
  return respuesta;
}

export async function proxy(request: NextRequest) {
  if (SERVICIO_SUSPENDIDO && process.env.SERVICIO_SUSPENDIDO !== 'no') {
    return respuestaSuspendido(request);
  }

  const host = (request.headers.get('host') ?? '')
    .split(':')[0].toLowerCase();
  const rutaPedida = request.nextUrl.pathname;

  if (host === HOST_PORTAL) {
    if (rutaPedida === '/') {
      const destino = request.nextUrl.clone();
      destino.pathname = '/portal';
      return NextResponse.rewrite(destino);
    }
    if (!esRutaPortal(rutaPedida)) {
      const destino = request.nextUrl.clone();
      destino.pathname = '/portal';
      destino.search = '';
      return NextResponse.redirect(destino);
    }
    return NextResponse.next();
  }
  if (esRutaPortal(rutaPedida)) {
    if (host === HOST_ERP) {
      return NextResponse.redirect(new URL(`https://${HOST_PORTAL}/`));
    }
    // Dirección de pruebas: el portal se abre sin pasar por la sesión del ERP
    return NextResponse.next();
  }

  let respuesta = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(porGuardar) {
          porGuardar.forEach(({ name, value }) => request.cookies.set(name, value));
          respuesta = NextResponse.next({ request });
          porGuardar.forEach(({ name, value, options }) =>
            respuesta.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // IMPORTANTE: getUser() valida el token contra el servidor de Supabase.
  // No usar getSession() aquí: ese solo lee la cookie y se puede falsificar.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const ruta = request.nextUrl.pathname;
  const esPublica = RUTAS_PUBLICAS.some((r) => ruta.startsWith(r));

  // Sin sesión y pidiendo algo protegido
  if (!user && !esPublica) {
    // Las rutas de API deben responder con un error, NO con una redirección.
    // Si redirigiéramos, un programa que consuma la API recibiría la página de
    // login con código 200 y creería que la llamada funcionó.
    if (ruta.startsWith('/api/')) {
      return NextResponse.json(
        { error: 'No autenticado. Inicie sesión para acceder a este recurso.' },
        { status: 401 }
      );
    }

    const destino = request.nextUrl.clone();
    destino.pathname = '/login';
    // Guardamos a dónde quería ir, para devolverlo ahí después de entrar
    destino.searchParams.set('destino', ruta);
    return NextResponse.redirect(destino);
  }

  // Con sesión y entrando al login → directo al panel. Salvo que se llegue
  // aquí PORQUE la cuenta está desactivada: entonces el login cierra esa
  // sesión, y mandarlo al panel sería un rebote sin fin panel ↔ login.
  if (user && ruta === '/login' && !request.nextUrl.searchParams.has('motivo')) {
    const destino = request.nextUrl.clone();
    destino.pathname = '/panel';
    destino.search = '';
    return NextResponse.redirect(destino);
  }

  /* ------------------------------------------------------------------------
     CONTROL DE ACCESO POR ROL
     Se comprueba aquí, ANTES de que la pantalla empiece a dibujarse. Si se
     dejara solo dentro de la página, Next.js ya habría enviado el esqueleto de
     carga y el usuario vería un parpadeo antes del rebote; además la respuesta
     saldría con código 200, que confunde a cualquier cliente automatizado.

     Esto NO sustituye a la seguridad de la base de datos: las políticas de
     PostgreSQL siguen siendo la última palabra. Esto es la primera puerta.
     ------------------------------------------------------------------------ */
  if (user && !esPublica && ruta !== '/') {
    const { data: ficha } = await supabase
      .from('usuarios')
      .select('rol, activo, debe_cambiar_clave')
      .eq('id', user.id)
      .single();

    // Cuenta desactivada: se cierra el paso por completo
    if (!ficha || !ficha.activo) {
      const destino = request.nextUrl.clone();
      destino.pathname = '/login';
      destino.searchParams.set('motivo', 'cuenta-inactiva');
      return NextResponse.redirect(destino);
    }

    /*
     * Contraseña temporal (la puso Gerencia al crear la cuenta o al
     * restablecerla): hasta cambiarla, la única pantalla es la de cambiarla.
     * Las API responden con un error en vez de redirigir.
     */
    if (ficha.debe_cambiar_clave && ruta !== '/cuenta/clave') {
      if (ruta.startsWith('/api/')) {
        return NextResponse.json(
          { error: 'Antes de seguir, cambie la contraseña temporal que le dio Gerencia.' },
          { status: 403 }
        );
      }
      const destino = request.nextUrl.clone();
      destino.pathname = '/cuenta/clave';
      destino.search = '';
      return NextResponse.redirect(destino);
    }

    if (!rolPuedeVerRuta(ficha.rol as Rol, ruta)) {
      if (ruta.startsWith('/api/')) {
        return NextResponse.json(
          { error: 'Su rol no tiene acceso a este recurso.' },
          { status: 403 }
        );
      }
      const destino = request.nextUrl.clone();
      destino.pathname = '/panel';
      destino.search = '';
      // Se avisa en el panel por qué no pudo entrar
      destino.searchParams.set('sinacceso', ruta);
      return NextResponse.redirect(destino);
    }
  }

  return respuesta;
}

export const config = {
  matcher: [
    /*
     * Se aplica a todo MENOS a los archivos estáticos y las imágenes, que no
     * necesitan comprobación de sesión y solo añadirían latencia.
     */
    '/((?!_next/static|_next/image|favicon.ico|logo.png|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
