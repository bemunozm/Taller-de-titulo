export const DOCUMENT_FILE = /^[\w-]+\.md$/

export type LegalLinkTarget =
  | { kind: 'document'; route: string }
  | { kind: 'external'; href: string }
  | { kind: 'anchor'; href: string }
  | { kind: 'none' }

function isHttpUrl(href: string): boolean {
  try {
    const { protocol } = new URL(href)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** Solo se enlaza lo que se sabe seguro: otro documento legal, un ancla de la página o un sitio http(s). */
export function classifyLegalHref(href: string, resolveRoute: (fileName: string) => string | undefined): LegalLinkTarget {
  const [file, hash] = href.split('#', 2)
  if (DOCUMENT_FILE.test(file)) {
    const route = resolveRoute(file)
    return route ? { kind: 'document', route: hash ? `${route}#${hash}` : route } : { kind: 'none' }
  }
  if (href.startsWith('#') && href.length > 1) {
    return { kind: 'anchor', href }
  }
  return isHttpUrl(href) ? { kind: 'external', href } : { kind: 'none' }
}
