import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { hasPermission, isValidRole, permissionForPath } from '@/lib/auth/roles';

/**
 * Page authentication & authorization.
 *
 * - API routes are NOT handled here; each route enforces its own auth via
 *   lib/auth/session.ts (so hardware endpoints can keep their own protocol).
 * - The old `pup_gate_demo_session` cookie was set by client JS and accepted
 *   as proof of login, which let anyone bypass authentication by setting a
 *   cookie. Only a Supabase session verified by `auth.getUser()` counts now.
 */
export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/data/Acs.aspx') ||
    pathname === '/GetStatus' ||
    pathname === '/SearchCardAcs'
  ) {
    return NextResponse.next();
  }

  let response = NextResponse.next({ request: { headers: request.headers } });

  const isPublicRoute = pathname.startsWith('/login') || pathname.startsWith('/_next');

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    if (pathname !== '/setup') {
      return NextResponse.rewrite(new URL('/setup', request.url));
    }
    return NextResponse.next({ request: { headers: request.headers } });
  }

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Clean up the legacy forgeable cookie if a browser still carries it
  if (request.cookies.get('pup_gate_demo_session')) {
    response.cookies.delete('pup_gate_demo_session');
  }

  if (pathname === '/') {
    return NextResponse.redirect(new URL(user ? '/dashboard' : '/login', request.url));
  }

  if (!user && !isPublicRoute) {
    const redirectUrl = new URL('/login', request.url);
    redirectUrl.searchParams.set('redirectTo', pathname + request.nextUrl.search);
    return NextResponse.redirect(redirectUrl);
  }

  if (user && pathname.startsWith('/login')) {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  // Role-based page access. Only restricted pages pay for a profile lookup.
  const required = user ? permissionForPath(pathname) : null;
  if (user && required && required !== 'viewDashboard' && required !== 'viewLogs' && required !== 'viewStudents') {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, active')
      .eq('id', user.id)
      .maybeSingle();
    const role = profile && profile.active !== false && isValidRole(profile.role) ? profile.role : null;
    if (!hasPermission(role, required)) {
      const url = new URL('/dashboard', request.url);
      url.searchParams.set('denied', pathname);
      return NextResponse.redirect(url);
    }
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
};
