// Shared by Next's redirects and the explicit App Router entries. Some hosts
// dispatch the app routes directly without running the configured redirects.
export const moved = {
  '/command-center/analysis': '/command-center',
  '/finance': '/command-center',
  '/command-center/countries': '/command-center',
  '/command-center/plan': '/command-center',
  '/command-center/legacy': '/command-center',
  '/analytics': '/command-center/customers',
  '/funnel': '/command-center',
  '/orders/list': '/orders',
  '/customer-directory': '/customers',
  '/whatsapp': '/messages',
  '/whatsapp/inbox': '/messages',
  '/today': '/workbench',
  '/growth': '/growth/intake',
} as const satisfies Record<`/${string}`, `/${string}`>;

export function legacyEntry(source: keyof typeof moved) {
  // Bind the destination at module load. Never use a forwarded host, next,
  // referrer or any other part of the incoming request to choose the target.
  const destination = moved[source];
  return function GET(request: Request) {
    // Keep repeated keys, blanks, ordering and existing percent-encoding.
    const location = destination + new URL(request.url).search;
    return new Response(null, {
      status: 307,
      headers: { Location: location, 'Cache-Control': 'private, no-store' },
    });
  };
}
