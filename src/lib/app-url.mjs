function isLoopback(hostname) {
  const host = hostname.replace(/\.$/, "");
  return host === "localhost" || host.endsWith(".localhost") ||
    /^127\./.test(host) || host === "[::1]" || host === "[::]" ||
    /^\[::ffff:7f[0-9a-f]{2}:/.test(host) || host === "0.0.0.0";
}

// Only configured origins are trusted; request Host/forwarded headers never
// decide where an authentication email sends someone.
export function getAppUrl(env = process.env) {
  const configured = env.APP_URL?.trim() || env.NEXT_PUBLIC_APP_URL?.trim();
  if (!configured) throw new Error("Set APP_URL or NEXT_PUBLIC_APP_URL to the application origin.");

  let url;
  try {
    url = new URL(configured);
  } catch {
    throw new Error("The application URL must be an absolute HTTP(S) origin.");
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("The application URL must be an HTTP(S) origin without credentials, a path, query, or fragment.");
  }

  const deployed = env.NODE_ENV === "production" || env.NETLIFY === "true" ||
    Boolean(env.CONTEXT && env.CONTEXT !== "dev");
  const loopback = isLoopback(url.hostname);
  if (deployed && loopback) {
    throw new Error("Deployed authentication redirects cannot use a loopback URL. Set the production application URL.");
  }
  if (url.protocol !== "https:" && (deployed || !loopback)) {
    throw new Error("Authentication redirects require HTTPS, except for local development.");
  }
  return url.origin;
}

export function getAuthRedirectUrl(env = process.env) {
  return new URL("/auth/confirm", getAppUrl(env)).toString();
}
