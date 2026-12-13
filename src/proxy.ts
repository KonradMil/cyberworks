/**
 * Page requests (everything except /api, Next.js assets and static files) get the `x-ww-request-path` header (path +
 * query) so `requireOperator()` can send an unauthenticated visitor to the sign-in and back to the same page. Any
 * incoming value of the header is replaced. `/api/*` is not matched: the ingest API (`/api/ingest/*`, source keys),
 * `/api/auth/*` and later `/api/health` are reachable without a session and do their own authentication.
 */
import { NextResponse, type NextRequest } from "next/server";

const REQUEST_PATH_HEADER = "x-ww-request-path";

export function proxy(req: NextRequest) {
  const url = req.nextUrl;
  const headers = new Headers(req.headers);
  headers.set(REQUEST_PATH_HEADER, `${url.pathname}${url.search}`);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ["/((?!api/|_next/|favicon\\.ico|.*\\.[a-zA-Z0-9]+$).*)"] };
