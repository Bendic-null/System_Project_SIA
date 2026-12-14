import { useState, type ReactNode } from 'react';
import { API_ROOT, SESSION_KEY } from '../api/client';

interface Props {
  href: string;
  children: ReactNode;
  className?: string;
}

export function DocumentLink({ href, children, className = 'font-semibold underline' }: Props) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const url = URL.parse(href);
  if (!url || !['https:', 'http:'].includes(url.protocol)) return <>—</>;
  // Never send a bearer token to an external document provider.
  if (url.origin !== new URL(API_ROOT, window.location.href).origin || !url.pathname.startsWith('/uploads/compliance/')) {
    return <a className={className} href={url.href} target="_blank" rel="noreferrer">{children}</a>;
  }

  async function download() {
    const token = sessionStorage.getItem(SESSION_KEY);
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch(href, { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' });
      if (sessionStorage.getItem(SESSION_KEY) !== token) return;
      if (response.status === 401) {
        sessionStorage.removeItem(SESSION_KEY);
        window.location.replace('/login');
        return;
      }
      if (!response.ok) throw new Error();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = new URL(href).pathname.split('/').pop()!.slice(37);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return <>
    <button type="button" className={className} onClick={download} disabled={loading}>
      {loading ? 'Downloading…' : children}
    </button>
    {failed && <small role="alert">Document unavailable.</small>}
  </>;
}
