import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { SERVER } from '../lib/api';

/** The built script this tab is running, e.g. /assets/index-AbC123.js. */
const running = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute('src') ?? '';

/**
 * K-OS stays loaded in a tab for days, so a new version would never reach it without a reload.
 * Every few minutes (and when the tab comes back into view) this checks which version the server
 * has, and offers a one-click reload when it differs.
 */
export function UpdateBar() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!SERVER) return;
    const mine = running();
    if (!mine) return;
    let stop = false;
    const check = async () => {
      if (stop || document.hidden) return;
      try {
        const html = await (await fetch('/', { cache: 'no-store', credentials: 'same-origin' })).text();
        const live = html.match(/\/assets\/index-[\w-]+\.js/)?.[0];
        if (live && !mine.endsWith(live)) setReady(true);
      } catch {
        /* offline: try again later */
      }
    };
    const t = setInterval(check, 5 * 60_000);
    const onShow = () => !document.hidden && void check();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('online', onShow);
    void check();
    return () => {
      stop = true;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('online', onShow);
    };
  }, []);
  if (!ready) return null;
  return (
    <div className="updatebar" role="status">
      <RefreshCw className="ic" />
      <span>A new version of K-OS is ready.</span>
      <button className="btn" onClick={() => location.reload()}>Reload now</button>
    </div>
  );
}
