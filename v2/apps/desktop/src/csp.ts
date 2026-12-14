const media = "mos-file:";

const directives = (entries: Record<string, readonly string[]>): string =>
  Object.entries(entries)
    .map(([name, sources]) => [name, ...sources].join(" "))
    .join("; ");

export const productionCsp = directives({
  "default-src": ["'self'"],
  "script-src": ["'self'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "blob:", media],
  "media-src": ["'self'", media],
  "frame-src": ["'self'", media],
  "font-src": ["'self'", "data:"],
  "connect-src": ["'self'"],
  "worker-src": ["'self'", "blob:"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'none'"],
  "frame-ancestors": ["'none'"],
});

export const developmentCsp = (devOrigin: string): string => {
  const ws = devOrigin.replace(/^http/, "ws");
  return directives({
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", media],
    "media-src": ["'self'", media],
    "frame-src": ["'self'", media],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", ws],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'none'"],
    "frame-ancestors": ["'none'"],
  });
};
