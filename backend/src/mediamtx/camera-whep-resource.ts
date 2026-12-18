import { isDirectCallNamespace } from './direct-call-credentials';

/**
 * WHEP session of a camera on MediaMTX (the `Location` of the answer). The
 * backend keeps it only where it must be able to close the session later
 * (the entrance cameras of a direct call: the video must not outlive the
 * call). It is later used in a `DELETE` against MediaMTX, so only the exact
 * shape `/<camera path>/whep/<uuid>` is accepted, never a `call/...` path.
 */

const SESSION_SECRET = /^[0-9a-f-]{36}$/i;

/** `Location` of a camera WHEP answer for `path`, or `null` if absent or unexpected. */
export function cameraWhepResource(
  location: unknown,
  path: string,
): string | null {
  if (typeof location !== 'string' || path.length === 0) {
    return null;
  }
  const cleanPath = path.replace(/^\/+/, '');
  if (isDirectCallNamespace(cleanPath)) {
    return null;
  }
  const prefix = `/${cleanPath}/whep/`;
  if (!location.startsWith(prefix)) {
    return null;
  }
  return SESSION_SECRET.test(location.slice(prefix.length)) ? location : null;
}

/** Is `resource` a camera WHEP session URL (as returned by `cameraWhepResource`)? */
export function isCameraWhepResource(resource: string): boolean {
  const match = /^\/(.+)\/whep\/([^/]+)$/.exec(resource);
  return (
    match !== null &&
    !isDirectCallNamespace(match[1]) &&
    !match[1]
      .split('/')
      .some((segment) => segment === '..' || segment === '') &&
    SESSION_SECRET.test(match[2])
  );
}
